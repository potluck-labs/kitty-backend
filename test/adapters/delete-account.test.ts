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
import { NotFound } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { DeleteAccount } from '../../src/users/application/delete-account.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap, overlapRecording } from '../support/overlap.js';
import { transactionPostingsOf } from '../support/postings.js';

const OPENED_AT = new Date('2026-12-21T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Deleting an Account with the real database adapters, logged in as `kitty_app`. */
describe('deleting an Account against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let nextChannelUserId = 8701;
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

  /** Ana, whose Default Account is Bank, at 15000, and who has Cash at 4000. */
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
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 4000 }));
    now = NOW;
  });

  /** 1000 from Bank to Cash. */
  function transfer() {
    return {
      userId,
      amount: 1000,
      fromAccountId: bank,
      toAccountId: cash,
      note: null,
      happenedAt: undefined,
    };
  }

  async function accountIds() {
    const user = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    return user?.accounts.map(({ id }) => id);
  }

  it('hides it, and keeps its row and its opening balance', async () => {
    await backend.get(DeleteAccount).execute({ userId, accountId: cash });

    expect(await accountIds()).not.toContain(cash);
    const row = await database
      .selectFrom('accounts')
      .select(['name', 'closed_at', 'deleted_at'])
      .where('id', '=', cash)
      .executeTakeFirst();
    expect(row).toEqual({ name: 'Cash', closed_at: null, deleted_at: NOW });
    expect(await backend.get(LedgerFrontDesk).balancesOf([cash])).toEqual(
      new Map([[cash, { balance: 4000, openingBalance: 4000 }]]),
    );
  });

  it('is refused while a Transaction is being recorded on it', async () => {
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
          .get(DeleteAccount)
          .execute({ userId, accountId: cash })
          .catch((error: unknown) => error),
    );

    expect(refusal).toMatchObject({ name: 'Conflict', code: 'account_has_postings' });
    expect(await accountIds()).toContain(cash);
    expect(await transactionPostingsOf(database, userId)).toMatchObject([
      { transaction_id: id, account_id: cash, amount: 1000 },
      { transaction_id: id, account_id: bank, amount: -1000 },
    ]);
  });

  it('keeps a Transaction from being recorded on it at the same time', async () => {
    const [, refusal] = await overlap(
      backend,
      (pausing) =>
        new DeleteAccount(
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

    expect(refusal).toBeInstanceOf(NotFound);
    expect(await accountIds()).not.toContain(cash);
    expect(await transactionPostingsOf(database, userId)).toEqual([]);
  });
});
