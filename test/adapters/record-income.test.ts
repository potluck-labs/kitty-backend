import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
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
import { overlap } from '../support/overlap.js';

const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Recording an Income with the real database adapters, logged in as `kitty_app`. */
describe('recording an Income against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let nextChannelUserId = 8201;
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
   * Ana in Berlin, whose Default Account is Bank at 15000, and who has Cash at 0. She opened both
   * on 1 November, so an Income after that needs no correction (ADR 0012).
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

  const income = {
    amount: 240000,
    accountId: undefined,
    note: null,
    happenedAt: undefined,
  };

  async function balanceOf(accountId: Id): Promise<number | undefined> {
    const sums = await backend.get(LedgerFrontDesk).balancesOf([accountId]);
    return sums.get(accountId)?.balance;
  }

  /** The Postings on the Ledger accounts of Ana's Book that belong to a Transaction. */
  function transactionPostings() {
    return database
      .selectFrom('postings')
      .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
      .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
      .where('books.user_id', '=', userId)
      .where('postings.transaction_id', 'is not', null)
      .orderBy('postings.amount', 'desc')
      .select([
        'postings.transaction_id',
        'postings.revision_number',
        'postings.amount',
        'ledger_accounts.kind',
        'ledger_accounts.account_id',
      ])
      .execute();
  }

  it('stores it with no Group and no Member, its Transaction date, and its two Postings', async () => {
    const happenedAt = new Date('2026-11-30T23:30:00.000Z');
    // An emoji is one character for Postgres too, so the longest Note of them fits.
    const note = '💶'.repeat(200);

    const { id } = await backend.get(RecordIncome).execute({ ...income, userId, note, happenedAt });

    const rows = await database
      .selectFrom('transactions')
      .innerJoin('transaction_revisions', 'transaction_revisions.transaction_id', 'transactions.id')
      .where('transactions.id', '=', id)
      .select([
        'transactions.kind',
        'transactions.group_id',
        'transactions.recorded_by_member_id',
        'transactions.recorded_at',
        'transactions.deleted_at',
        'transaction_revisions.number',
        'transaction_revisions.author_member_id',
        'transaction_revisions.recorded_at as revised_at',
        'transaction_revisions.happened_at',
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        sql<string>`transaction_revisions.happened_on::text`.as('happened_on'),
        'transaction_revisions.category_id',
        'transaction_revisions.merchant',
        'transaction_revisions.note',
        'transaction_revisions.split',
      ])
      .execute();
    expect(rows).toEqual([
      {
        kind: 'income',
        group_id: null,
        recorded_by_member_id: null,
        recorded_at: NOW,
        deleted_at: null,
        number: 1,
        author_member_id: null,
        revised_at: NOW,
        happened_at: happenedAt,
        happened_on: '2026-12-01',
        category_id: null,
        merchant: null,
        note,
        split: null,
      },
    ]);
    const onRevision = { transaction_id: id, revision_number: 1 };
    expect(await transactionPostings()).toEqual([
      { ...onRevision, amount: 240000, kind: 'account', account_id: bank },
      { ...onRevision, amount: -240000, kind: 'income', account_id: null },
    ]);
    expect(await balanceOf(bank)).toBe(255000);
  });

  it('leaves nothing when a step after writing it fails', async () => {
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    const attempted: Id[] = [];
    const failing: TransactionRepository = {
      add: async (transaction) => {
        await transactions.add(transaction);
        attempted.push(transaction.id);
        throw new Error('The step failed after writing its rows.');
      },
    };
    const recordIncome = new RecordIncome(
      backend.get(UsersFrontDesk),
      backend.get<BookRepository>(BOOK_REPOSITORY),
      failing,
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      clock,
      systemRandom,
    );

    const recording = recordIncome.execute({ ...income, userId });

    await expect(recording).rejects.toThrow('The step failed after writing its rows.');
    expect(attempted).toHaveLength(1);
    const stored = await database
      .selectFrom('transactions')
      .where('id', 'in', attempted)
      .select('id')
      .execute();
    expect(stored).toEqual([]);
    expect(await transactionPostings()).toEqual([]);
    expect(await balanceOf(bank)).toBe(15000);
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
          .get(RecordIncome)
          .execute({ ...income, userId, accountId: cash })
          .catch((error: unknown) => error),
    );

    expect(closed.closedAt).toEqual(NOW);
    expect(refusal).toBeInstanceOf(AccountClosed);
    expect(await transactionPostings()).toEqual([]);
    expect(await balanceOf(cash)).toBe(0);
  });
});
