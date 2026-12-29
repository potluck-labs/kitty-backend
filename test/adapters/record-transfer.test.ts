import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import type { Clock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { AccountClosed } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { balancesOfBankAndCash } from '../support/balances.js';
import { overlap, overlapRecording } from '../support/overlap.js';
import { transactionPostingsOf } from '../support/postings.js';

const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Recording a Transfer with the real database adapters, logged in as `kitty_app`. */
describe('recording a Transfer against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let nextChannelUserId = 8301;
  let userId: Id;
  let bank: Id;
  let cash: Id;

  beforeAll(async () => {
    backend = await startBackend({ clock });
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /**
   * Ana, with Bank at 15000 and Cash at 0. She opened both on 1 November, so a Transfer after that
   * needs no correction (ADR 0012).
   */
  beforeEach(async () => {
    now = OPENED_AT;
    ({ userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    }));
    const addAccount = backend.get(AddAccount);
    ({ id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 }));
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 }));
    now = NOW;
  });

  /** 4000 from Bank to Cash. */
  function transfer() {
    return {
      userId,
      amount: 4000,
      fromAccountId: bank,
      toAccountId: cash,
      note: 'for the market',
      happenedAt: undefined,
    };
  }

  it('stores it with no Group and no Member, and with two Postings that sum to zero', async () => {
    const { id } = await backend.get(RecordTransfer).execute(transfer());

    const rows = await database
      .selectFrom('transactions')
      .innerJoin('transaction_revisions', 'transaction_revisions.transaction_id', 'transactions.id')
      .where('transactions.id', '=', id)
      .select([
        'transactions.kind',
        'transactions.group_id',
        'transactions.recorded_by_member_id',
        'transaction_revisions.number',
        'transaction_revisions.author_member_id',
        'transaction_revisions.note',
      ])
      .execute();
    expect(rows).toEqual([
      {
        kind: 'transfer',
        group_id: null,
        recorded_by_member_id: null,
        number: 1,
        author_member_id: null,
        note: 'for the market',
      },
    ]);
    const postings = await transactionPostingsOf(database, userId);
    const onRevision = {
      transaction_id: id,
      revision_number: 1,
      is_correction: false,
      kind: 'account',
      category_id: null,
      other_member_id: null,
    };
    expect(postings).toEqual([
      { ...onRevision, amount: 4000, account_id: cash },
      { ...onRevision, amount: -4000, account_id: bank },
    ]);
    expect(postings.reduce((sum, { amount }) => sum + amount, 0)).toBe(0);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 11000,
      cash: 4000,
    });
  });

  // Its Postings and their corrections are the same amounts on the same Ledger accounts.
  it('still says which Account it left, which it entered, and its amount when it happened before both opened', async () => {
    const happenedAt = new Date('2026-10-31T12:00:00.000Z');

    await backend.get(RecordTransfer).execute({ ...transfer(), happenedAt });

    const postings = await transactionPostingsOf(database, userId);
    const moved = postings.filter((posting) => !posting.is_correction);
    expect(moved).toMatchObject([
      { amount: 4000, account_id: cash },
      { amount: -4000, account_id: bank },
    ]);
    expect(postings).toHaveLength(6);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({ bank: 15000, cash: 0 });
  });

  it('keeps its Account from closing while it is being recorded', async () => {
    const [{ id }, refusal] = await overlapRecording(
      backend,
      (pausing) =>
        new RecordTransfer(
          backend.get(UsersFrontDesk),
          backend.get<BookRepository>(BOOK_REPOSITORY),
          pausing,
          backend.get(GetTransaction),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          clock,
          systemRandom,
        ).execute(transfer()),
      () =>
        backend
          .get(CloseAccount)
          .execute({ userId, accountId: cash })
          .catch((error: unknown) => error),
    );

    expect(refusal).toMatchObject({ name: 'Conflict', code: 'account_not_empty' });
    expect(await transactionPostingsOf(database, userId)).toMatchObject([
      { transaction_id: id, account_id: cash },
      { transaction_id: id, account_id: bank },
    ]);
  });

  it('is refused on an Account that is closed at the same time', async () => {
    const [closed, refusal] = await overlap(
      backend,
      (pausing) =>
        new CloseAccount(
          pausing,
          backend.get(LedgerFrontDesk),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          clock,
        ).execute({ userId, accountId: cash }),
      () =>
        backend
          .get(RecordTransfer)
          .execute(transfer())
          .catch((error: unknown) => error),
    );

    expect(closed.closedAt).toEqual(NOW);
    expect(refusal).toBeInstanceOf(AccountClosed);
    expect(await transactionPostingsOf(database, userId)).toEqual([]);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({ bank: 15000, cash: 0 });
  });
});
