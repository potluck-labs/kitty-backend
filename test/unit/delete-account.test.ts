import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { newIncome } from '../../src/ledger/domain/income.js';
import { NotFound } from '../../src/shared/refusals.js';
import { DeleteAccount } from '../../src/users/application/delete-account.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { type Account, newUser } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryTransactions,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const OPENED_AT = new Date('2026-12-21T09:00:00.000Z');
const CLOSED_AT = new Date('2026-12-23T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');

/**
 * Ana, whose Default Account is Bank, at 15000. Cash is at 4000, and Old card, at -32000, is
 * Closed. The opening balance of a Closed Account can change, so its balance is not always zero.
 */
async function setUp() {
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const transactions = new InMemoryTransactions(books);
  const ledger = fakeLedger({ clock, random, books, transactions });
  const ana = newUser({
    ids: {
      user: 'ana',
      channelIdentity: 'ana-telegram',
      untrackedMoney: 'untracked',
      personalGroup: 'personal',
    },
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    acceptedAt: OPENED_AT,
  });
  await users.add({
    ...ana,
    defaultAccountId: 'bank',
    accounts: [
      ...ana.accounts,
      account('bank', 'Bank'),
      account('cash', 'Cash'),
      account('old-card', 'Old card', CLOSED_AT),
    ],
  });
  for (const [accountId, openingBalance] of [
    ['bank', 15000],
    ['cash', 4000],
    ['old-card', -32000],
  ] as const) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-12-21', openingBalance });
  }
  const usersDesk = new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []);
  const groupsDesk = new GroupsFrontDesk(new InMemoryGroups(), clock, random);
  const recordTransfer = new RecordTransfer(
    usersDesk,
    books,
    transactions,
    new GetTransaction(usersDesk, groupsDesk, new InMemoryCategories(), transactions),
    passThroughUnitOfWork,
    clock,
    random,
  );
  // Untracked money can have Transactions too, so its refusal must come before theirs.
  let nextId = 1;
  const newId = () => `untracked-${String(nextId++)}`;
  const ledgerAccountId = await books.addUntrackedMoneyLedgerAccountIfMissing({
    id: newId(),
    bookId: books.bookOf('ana')?.id ?? '',
    accountId: 'untracked',
  });
  const noOpening = { openedAt: null, correctionLedgerAccountId: 'correction' };
  await transactions.add(
    newIncome(
      { amount: 1000, accountId: undefined, note: null, happenedAt: undefined },
      {
        postings: [
          { ...noOpening, ledgerAccountId, amount: 1000 },
          { ...noOpening, ledgerAccountId: 'income', amount: -1000 },
        ],
        timeZone: 'UTC',
        now: NOW,
      },
      newId,
    ),
  );
  const deleteAccount = new DeleteAccount(users, ledger, passThroughUnitOfWork, clock);
  return {
    ledger,
    remove: (accountId: string) => deleteAccount.execute({ userId: 'ana', accountId }),
    transfer: (fromAccountId: string, toAccountId: string) =>
      recordTransfer.execute({
        userId: 'ana',
        amount: 1000,
        fromAccountId,
        toAccountId,
        note: null,
        happenedAt: undefined,
      }),
    accountIds: async () => (await users.findById('ana'))?.accounts.map(({ id }) => id),
  };
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  const nameKey = name.toLowerCase().replaceAll(' ', '');
  return { id, name, nameKey, openedAt: OPENED_AT, closedAt };
}

const ALL = ['bank', 'cash', 'old-card', 'untracked'];

describe('deleting an Account', () => {
  it('takes out an Account that has only its opening balance, and no other', async () => {
    const { accountIds, remove } = await setUp();

    await remove('cash');

    expect(await accountIds()).toEqual(['bank', 'old-card', 'untracked']);
  });

  it('takes out a Closed Account that has only its opening balance', async () => {
    const { accountIds, remove } = await setUp();

    await remove('old-card');

    expect(await accountIds()).toEqual(['bank', 'cash', 'untracked']);
  });

  it('takes out an Account whose opening balance changed', async () => {
    const { accountIds, ledger, remove } = await setUp();
    await ledger.changeOpeningBalance({ accountId: 'cash', openingBalance: 5500 });

    await remove('cash');

    expect(await accountIds()).toEqual(['bank', 'old-card', 'untracked']);
  });

  // Each one also breaks the rules after its own, except the last, so this holds the order too.
  // The Transfer and its way back leave every Account balance equal to its opening balance.
  it.each([
    ['the Default Account', 'bank', 'default_account'],
    ['an Account with Transactions that sum to zero', 'cash', 'account_has_postings'],
  ])('refuses %s', async (_case, id, code) => {
    const { accountIds, remove, transfer } = await setUp();
    await transfer('bank', 'cash');
    await transfer('cash', 'bank');

    await expect(remove(id)).rejects.toMatchObject({ name: 'Conflict', code });

    expect(await accountIds()).toEqual(ALL);
  });

  it('refuses Untracked money', async () => {
    const { accountIds, remove } = await setUp();

    await expect(remove('untracked')).rejects.toMatchObject({
      name: 'Conflict',
      code: 'untracked_money_restricted',
    });

    expect(await accountIds()).toEqual(ALL);
  });

  it("refuses an Account deleted before, and one that isn't the User's, as not found", async () => {
    const { remove } = await setUp();
    await remove('cash');

    await expect(remove('cash')).rejects.toThrow(NotFound);
    await expect(remove('bea-cash')).rejects.toThrow(NotFound);
  });
});
