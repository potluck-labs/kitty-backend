import { describe, expect, it } from 'vitest';
import { AddAccount } from '../../src/users/application/add-account.js';
import { type Account, newUser, type User } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryBooks,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

// Already 25 December in Tokyo, where Ana's days start and end.
const NOW = new Date('2026-12-24T15:30:00.000Z');
// Sorts before the ids of the Accounts Ana adds later.
const UNTRACKED_MONEY_ID = '0-untracked-money';

/** Adding an Account over the fakes, for Ana, who has Untracked money and these other Accounts. */
async function setUp(accounts: readonly Account[] = []) {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const ledger = fakeLedger({ clock, random, books });
  const newAna = newUser({
    ids: {
      user: 'ana',
      channelIdentity: 'ana-telegram',
      untrackedMoney: UNTRACKED_MONEY_ID,
      personalGroup: 'personal',
    },
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    acceptedAt: NOW,
  });
  const ana: User = {
    ...newAna,
    timeZone: 'Asia/Tokyo',
    accounts: [...newAna.accounts, ...accounts],
  };
  await users.add(ana);
  const addAccount = new AddAccount(users, ledger, passThroughUnitOfWork, clock, random);
  return {
    users,
    books,
    add: (name: string, openingBalance = 0) =>
      addAccount.execute({ userId: ana.id, name, openingBalance }),
    ana: async () => (await users.findById(ana.id)) ?? ana,
  };
}

/** An Account Ana had before. */
function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: NOW, closedAt };
}

describe('adding an Account', () => {
  it('makes the first Account the Default Account, and not the second', async () => {
    const { add, ana } = await setUp();

    const bank = await add('Bank', 15000);
    const cash = await add('Cash', 2000);

    expect(bank).toEqual({
      id: bank.id,
      name: 'Bank',
      balance: 15000,
      openingBalance: 15000,
      isDefault: true,
      isUntracked: false,
      closedAt: null,
    });
    expect(cash).toMatchObject({ name: 'Cash', balance: 2000, isDefault: false });
    const { accounts, defaultAccountId } = await ana();
    expect(defaultAccountId).toBe(bank.id);
    expect(accounts).toMatchObject([
      { id: UNTRACKED_MONEY_ID },
      { id: bank.id, name: 'Bank', nameKey: 'bank', openedAt: NOW, closedAt: null },
      { id: cash.id, name: 'Cash', nameKey: 'cash', openedAt: NOW, closedAt: null },
    ]);
  });

  it.each([
    { openingBalance: 0, opposite: 0 },
    { openingBalance: -32000, opposite: 32000 },
  ])(
    'writes opening Postings for $openingBalance that sum to zero',
    async ({ openingBalance, opposite }) => {
      const { add, books } = await setUp();

      const account = await add('Credit card', openingBalance);

      expect(account).toMatchObject({ balance: openingBalance, openingBalance });
      const [opening, ...others] = books.allOpenings();
      expect(others).toEqual([]);
      expect(opening).toMatchObject({
        accountId: account.id,
        bookId: books.bookOf('ana')?.id,
        openedOn: '2026-12-25',
      });
      expect(
        opening?.postings.map(({ ledgerAccountId, amount }) => ({ ledgerAccountId, amount })),
      ).toEqual([
        { ledgerAccountId: opening?.ledgerAccountId, amount: openingBalance },
        { ledgerAccountId: books.bookOf('ana')?.openingBalanceLedgerAccountId, amount: opposite },
      ]);
    },
  );

  it('takes every opening balance of a User from the same Opening balance Ledger account', async () => {
    const { add, books } = await setUp();

    await add('Bank', 15000);
    await add('Cash', 2000);

    const opposites = books.allOpenings().map(({ postings }) => postings[1]);
    const openingBalanceLedgerAccountId = books.bookOf('ana')?.openingBalanceLedgerAccountId;
    expect(opposites).toMatchObject([
      { ledgerAccountId: openingBalanceLedgerAccountId, amount: -15000 },
      { ledgerAccountId: openingBalanceLedgerAccountId, amount: -2000 },
    ]);
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['', 'name_invalid'],
    ['a'.repeat(65), 'name_invalid'],
    ['Untracked', 'name_reserved'],
    ['un-tracked', 'name_reserved'],
    // Postgres stores no NUL character, and half of a surrogate pair only damaged.
    ['Visa\u0000', 'name_invalid'],
    ['Cash\ud800', 'name_invalid'],
  ])('refuses the name %j with %s', async (name, code) => {
    const { add, ana, books } = await setUp();

    await expect(add(name)).rejects.toMatchObject({ errors: [{ field: 'name', code }] });

    expect((await ana()).accounts).toHaveLength(1);
    expect(books.allOpenings()).toEqual([]);
  });

  it('takes a name of 64 characters, counting each emoji as one', async () => {
    const { add } = await setUp();
    const name = `Bank${'🏠'.repeat(60)}`;

    await expect(add(name)).resolves.toMatchObject({ name });
  });

  describe('refuses a name that matches another Account with name_taken', () => {
    it.each([
      ['an open one', null],
      ['a Closed one', NOW],
    ])('for %s', async (_case, closedAt) => {
      const { add, ana } = await setUp([account('1-bank', 'Bank', closedAt)]);

      await expect(add('bank')).rejects.toMatchObject({ code: 'name_taken' });

      expect((await ana()).accounts).toHaveLength(2);
    });

    it('but not for a deleted one, whose name is free', async () => {
      const { add, users } = await setUp([account('1-bank', 'Bank')]);
      users.deleteAccount('1-bank');

      await expect(add('bank')).resolves.toMatchObject({ name: 'bank' });
    });
  });

  describe('refuses the 21st Account with limit_reached', () => {
    const twenty = Array.from({ length: 20 }, (_, index) =>
      // One of them is closed, and it counts too.
      account(`1-account-${index}`, `Account${index}`, index === 0 ? NOW : null),
    );

    it('not counting Untracked money', async () => {
      const { add, ana } = await setUp(twenty.slice(1));

      await add('The twentieth');
      await expect(add('One more')).rejects.toMatchObject({
        code: 'limit_reached',
        limit: 'user_accounts',
      });

      expect((await ana()).accounts).toHaveLength(21);
    });

    it('not counting a deleted Account', async () => {
      const { add, users } = await setUp(twenty);
      await expect(add('One more')).rejects.toMatchObject({ code: 'limit_reached' });
      users.deleteAccount('1-account-7');

      await expect(add('One more')).resolves.toMatchObject({ name: 'One more' });
    });
  });
});
