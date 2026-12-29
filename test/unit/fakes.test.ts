import { describe, expect, it } from 'vitest';
import { newIncome } from '../../src/ledger/domain/income.js';
import { newUser } from '../../src/users/domain/user.js';
import {
  InMemoryAccountBalances,
  InMemoryBooks,
  InMemoryTransactions,
  InMemoryUsers,
} from '../support/fakes.js';

const SIGNED_UP_AT = new Date('2026-12-21T09:00:00.000Z');
const LATER = new Date('2026-12-22T09:00:00.000Z');

const ANA = newUser({
  ids: {
    user: 'ana',
    channelIdentity: 'ana-telegram',
    untrackedMoney: '0-untracked-money',
    personalGroup: 'personal',
  },
  channel: 'telegram',
  channelUserId: '1001',
  username: 'ana',
  noticeVersion: 1,
  acceptedAt: SIGNED_UP_AT,
});

describe('the fake user repository', () => {
  // The adapter inserts only the records that aren't there yet.
  it('keeps an accepted notice record that is already there, and adds a new one', async () => {
    const users = new InMemoryUsers();
    await users.add(ANA);

    await users.save({
      ...ANA,
      noticeAcceptances: [
        { version: 1, acceptedAt: LATER },
        { version: 2, acceptedAt: LATER },
      ],
    });

    expect((await users.findById('ana'))?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: SIGNED_UP_AT },
      { version: 2, acceptedAt: LATER },
    ]);
  });

  // The adapter never writes `opened_at` again.
  it('saves a changed name and closing time of an Account, but not its opening time', async () => {
    const users = new InMemoryUsers();
    const bank = { id: '1-bank', name: 'Bank', nameKey: 'bank', openedAt: SIGNED_UP_AT };
    await users.add({ ...ANA, accounts: [...ANA.accounts, { ...bank, closedAt: null }] });

    const changed = { id: '1-bank', name: 'Savings', nameKey: 'savings', closedAt: LATER };
    await users.save({ ...ANA, accounts: [...ANA.accounts, { ...changed, openedAt: LATER }] });

    expect((await users.findById('ana'))?.accounts).toEqual([
      ...ANA.accounts,
      { ...changed, openedAt: SIGNED_UP_AT },
    ]);
  });

  // The adapter writes `deleted_at` for the newly deleted ones, and never for one that is missing.
  it('takes out a newly deleted Account, but not one that is only missing', async () => {
    const users = new InMemoryUsers();
    const open = { openedAt: SIGNED_UP_AT, closedAt: null };
    const bank = { id: '1-bank', name: 'Bank', nameKey: 'bank', ...open };
    const cash = { id: '2-cash', name: 'Cash', nameKey: 'cash', ...open };
    await users.add({ ...ANA, accounts: [...ANA.accounts, bank, cash] });

    await users.save({ ...ANA, newlyDeletedAccounts: [{ id: cash.id, deletedAt: LATER }] });

    expect(await users.findById('ana')).toEqual({ ...ANA, accounts: [...ANA.accounts, bank] });
  });
});

describe('the fake book repository', () => {
  it('keeps the Ledger account that Untracked money already has', async () => {
    const books = new InMemoryBooks();
    const untrackedMoney = { bookId: 'anas-book', accountId: 'untracked' };

    expect(
      await books.addUntrackedMoneyLedgerAccountIfMissing({ ...untrackedMoney, id: 'first' }),
    ).toBe('first');
    expect(
      await books.addUntrackedMoneyLedgerAccountIfMissing({ ...untrackedMoney, id: 'later' }),
    ).toBe('first');
    expect(await books.ledgerAccountOf('untracked')).toBe('first');
  });

  it('keeps one Ledger account for each Category in each Book', async () => {
    const books = new InMemoryBooks();
    const add = (id: string, bookId: string, categoryId: string) =>
      books.addCategoryTotalLedgerAccountIfMissing({ id, bookId, categoryId });

    expect(await add('1', 'anas-book', 'groceries')).toBe('1');
    expect(await add('2', 'anas-book', 'rent')).toBe('2');
    expect(await add('3', 'bens-book', 'groceries')).toBe('3');
    expect(await add('4', 'anas-book', 'groceries')).toBe('1');
  });

  it('finds no Ledger account for an Account that has none', async () => {
    await expect(new InMemoryBooks().ledgerAccountOf('untracked')).rejects.toThrow();
  });
});

describe('the fake Account balances', () => {
  // The adapter sums the rows in `postings`, so an Account that has none gives no row.
  it('sum the Postings on Untracked money, which has no opening balance', async () => {
    const books = new InMemoryBooks();
    const transactions = new InMemoryTransactions();
    const balances = new InMemoryAccountBalances(books, transactions);
    const ledgerAccountId = 'untracked-ledger-account';
    const noOpening = { openedAt: null, correctionLedgerAccountId: 'correction' };
    let nextId = 1;
    await books.addUntrackedMoneyLedgerAccountIfMissing({
      id: ledgerAccountId,
      bookId: 'anas-book',
      accountId: 'untracked',
    });

    expect(await balances.balancesOf(['untracked'])).toEqual(new Map());

    for (const amount of [1250, 300]) {
      const income = newIncome(
        { amount, accountId: undefined, note: null, happenedAt: undefined },
        {
          postings: [
            { ...noOpening, ledgerAccountId, amount },
            { ...noOpening, ledgerAccountId: 'income', amount: -amount },
          ],
          timeZone: 'UTC',
          now: LATER,
        },
        () => `id-${String(nextId++)}`,
      );
      await transactions.add(income);
    }

    expect(await balances.balancesOf(['untracked'])).toEqual(
      new Map([['untracked', { balance: 1550, openingBalance: null }]]),
    );
  });
});
