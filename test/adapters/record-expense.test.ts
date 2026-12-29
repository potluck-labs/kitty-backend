import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { NotifyParties } from '../../src/ledger/application/notify-parties.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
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

/** Recording an Expense with the real database adapters, logged in as `kitty_app`. */
describe('recording an Expense against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let nextChannelUserId = 8401;
  let userId: Id;
  let groupId: Id;
  let memberId: Id;
  let categoryId: Id;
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
   * Ana, with Bank at 15000 as her Default Account, and Cash at 0. She opened both on 1 November,
   * so an Expense after that needs no correction (ADR 0012).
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
    const [personal] = await backend.get(GroupsFrontDesk).currentGroupsOf(userId);
    groupId = personal?.id ?? '';
    memberId = personal?.members[0]?.id ?? '';
    const categories = await backend
      .get<CategoryRepository>(CATEGORY_REPOSITORY)
      .listForGroup(groupId);
    categoryId = categories.find(({ name }) => name === 'Eating out')?.id ?? '';
    const addAccount = backend.get(AddAccount);
    ({ id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 }));
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 }));
    now = NOW;
  });

  /** 450 on Eating out in Ana's Personal Group, from Cash. */
  function expense() {
    return {
      userId,
      amount: 450,
      groupId,
      categoryId,
      payerMemberId: memberId,
      accountId: cash,
      split: { kind: 'percent', shares: [{ member_id: memberId, percent: 100 }] },
      merchant: 'lidl',
      note: 'team lunch',
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    } as const;
  }

  it('stores its Group, its Member, and on its revision the author, Category, Merchant, and Split', async () => {
    const { id } = await backend.get(RecordExpense).execute(expense());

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
        'transaction_revisions.category_id',
        'transaction_revisions.merchant',
        'transaction_revisions.note',
        'transaction_revisions.split',
      ])
      .execute();
    expect(rows).toEqual([
      {
        kind: 'expense',
        group_id: groupId,
        recorded_by_member_id: memberId,
        number: 1,
        author_member_id: memberId,
        category_id: categoryId,
        merchant: 'lidl',
        note: 'team lunch',
        split: { kind: 'percent', shares: [{ member_id: memberId, percent: 100 }] },
      },
    ]);
  });

  it("stores two Postings that sum to zero, on the sender's Category total and the Account", async () => {
    const { id } = await backend.get(RecordExpense).execute(expense());

    const postings = await transactionPostingsOf(database, userId);
    const onRevision = {
      transaction_id: id,
      revision_number: 1,
      is_correction: false,
      other_member_id: null,
    };
    expect(postings).toEqual([
      { ...onRevision, amount: 450, kind: 'category', account_id: null, category_id: categoryId },
      { ...onRevision, amount: -450, kind: 'account', account_id: cash, category_id: null },
    ]);
    expect(postings.reduce((sum, { amount }) => sum + amount, 0)).toBe(0);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 15000,
      cash: -450,
    });
  });

  it('stores its correction next to its Category total when it happened before Cash opened', async () => {
    const happenedAt = new Date('2026-10-31T12:00:00.000Z');

    const { id } = await backend.get(RecordExpense).execute({ ...expense(), happenedAt });

    const onRevision = {
      transaction_id: id,
      revision_number: 1,
      is_correction: false,
      other_member_id: null,
    };
    const corrected = { ...onRevision, is_correction: true };
    const onCash = { kind: 'account', account_id: cash, category_id: null };
    expect(await transactionPostingsOf(database, userId)).toEqual([
      { ...corrected, ...onCash, amount: 450 },
      { ...onRevision, amount: 450, kind: 'category', account_id: null, category_id: categoryId },
      { ...onRevision, ...onCash, amount: -450 },
      { ...corrected, amount: -450, kind: 'correction', account_id: null, category_id: null },
    ]);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({ bank: 15000, cash: 0 });
  });

  it('keeps its Account from closing while it is being recorded', async () => {
    const [{ id }, refusal] = await overlapRecording(
      backend,
      (pausing) =>
        new RecordExpense(
          backend.get(UsersFrontDesk),
          backend.get(GroupsFrontDesk),
          backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
          backend.get<BookRepository>(BOOK_REPOSITORY),
          pausing,
          backend.get(GetTransaction),
          backend.get(NotifyParties),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          clock,
          systemRandom,
        ).execute(expense()),
      () =>
        backend
          .get(CloseAccount)
          .execute({ userId, accountId: cash })
          .catch((error: unknown) => error),
    );

    expect(refusal).toMatchObject({ name: 'Conflict', code: 'account_not_empty' });
    expect(await transactionPostingsOf(database, userId)).toMatchObject([
      { transaction_id: id, category_id: categoryId },
      { transaction_id: id, account_id: cash },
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
          .get(RecordExpense)
          .execute(expense())
          .catch((error: unknown) => error),
    );

    expect(closed.closedAt).toEqual(NOW);
    expect(refusal).toBeInstanceOf(AccountClosed);
    expect(await transactionPostingsOf(database, userId)).toEqual([]);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({ bank: 15000, cash: 0 });
  });
});
