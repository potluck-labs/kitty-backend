import { describe, expect, it } from 'vitest';
import type { AccountOpening } from '../../src/ledger/domain/account-opening.js';
import { NotFound } from '../../src/shared/refusals.js';
import {
  UpdateAccount,
  type UpdateAccountRequest,
} from '../../src/users/application/update-account.js';
import { type Account, newUser, type User } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryBooks,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const OPENED_AT = new Date('2026-12-21T09:00:00.000Z');
const OPENED_ON = '2026-12-21';
const CLOSED_AT = new Date('2026-12-23T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');

const BANK = account('ana-bank', 'Bank');
const CASH = account('ana-cash', 'Cash');
const OLD_CARD = account('ana-old-card', 'Old card', CLOSED_AT);
const DELETED = account('ana-deleted', 'Savings');

function account(id: string, name: string, closedAt: Date | null = null): Account {
  const nameKey = name.toLowerCase().replaceAll(' ', '');
  return { id, name, nameKey, openedAt: OPENED_AT, closedAt };
}

/** A User with Untracked money and these other Accounts. */
function user(id: string, channelUserId: string, accounts: readonly Account[]): User {
  const signedUp = newUser({
    ids: {
      user: id,
      channelIdentity: `${id}-telegram`,
      untrackedMoney: `${id}-untracked`,
      personalGroup: `${id}-personal`,
    },
    channel: 'telegram',
    channelUserId,
    username: id,
    noticeVersion: 1,
    acceptedAt: OPENED_AT,
  });
  return { ...signedUp, accounts: [...signedUp.accounts, ...accounts] };
}

/**
 * Changing an Account over the fakes, four days after it opened. Ana has Bank at 15000, Cash at
 * 0, the Closed Account Old card at -32000, and Savings, which she deleted.
 */
async function setUp() {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const ledger = fakeLedger({ clock: fixedClock(NOW), random: countingRandom(), books });
  await users.add(user('ana', '1001', [BANK, CASH, OLD_CARD, DELETED]));
  await users.add(user('bea', '1002', [account('bea-cash', "Bea's cash")]));
  for (const [userId, accountId, openingBalance] of [
    ['ana', BANK.id, 15000],
    ['ana', CASH.id, 0],
    ['ana', OLD_CARD.id, -32000],
    ['ana', DELETED.id, 500],
    ['bea', 'bea-cash', 700],
  ] as const) {
    await ledger.openAccount({ userId, accountId, openedOn: OPENED_ON, openingBalance });
  }
  users.deleteAccount(DELETED.id);
  const updateAccount = new UpdateAccount(users, ledger, passThroughUnitOfWork);
  return {
    books,
    openingOf: (accountId: string): AccountOpening => {
      const [opening, ...others] = books.allOpenings().filter((one) => one.accountId === accountId);
      if (opening === undefined || others.length > 0) throw new Error('Not exactly one opening.');
      return opening;
    },
    update: (accountId: string, change: Omit<UpdateAccountRequest, 'userId' | 'accountId'>) =>
      updateAccount.execute({ userId: 'ana', accountId, ...change }),
    /** One of Ana's Accounts as it is stored now. */
    stored: async (accountId: string) =>
      (await users.findById('ana'))?.accounts.find(({ id }) => id === accountId),
  };
}

describe('renaming an Account', () => {
  it('gives it the new name, and changes nothing else', async () => {
    const { update, stored } = await setUp();

    const renamed = await update(BANK.id, { name: 'Giro-Konto' });

    expect(renamed).toEqual({
      id: BANK.id,
      name: 'Giro-Konto',
      balance: 15000,
      openingBalance: 15000,
      isDefault: false,
      isUntracked: false,
      closedAt: null,
    });
    expect(await stored(BANK.id)).toEqual({ ...BANK, name: 'Giro-Konto', nameKey: 'girokonto' });
    expect(await stored(CASH.id)).toEqual(CASH);
  });

  it.each([
    ['bank', 'bank'],
    ['B-A-N-K', 'bank'],
    // The name it has now.
    ['Bank', 'bank'],
  ])('takes %j for "Bank", which matches only its own name', async (name, nameKey) => {
    const { update, stored } = await setUp();

    await expect(update(BANK.id, { name })).resolves.toMatchObject({ name });

    expect(await stored(BANK.id)).toEqual({ ...BANK, name, nameKey });
  });

  it('renames a Closed Account, which stays closed', async () => {
    const { update, stored } = await setUp();

    const renamed = await update(OLD_CARD.id, { name: 'Visa' });

    expect(renamed).toMatchObject({ name: 'Visa', balance: -32000, closedAt: CLOSED_AT });
    expect(await stored(OLD_CARD.id)).toEqual({ ...OLD_CARD, name: 'Visa', nameKey: 'visa' });
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['', 'name_invalid'],
    ['a'.repeat(65), 'name_invalid'],
    ['un-tracked', 'name_reserved'],
  ])('refuses the name %j with %s', async (name, code) => {
    const { update, stored } = await setUp();

    await expect(update(BANK.id, { name })).rejects.toMatchObject({
      errors: [{ field: 'name', code }],
    });

    expect(await stored(BANK.id)).toEqual(BANK);
  });

  it.each([
    ['an open Account', 'cash'],
    ['a Closed Account', 'Old-Card'],
  ])('refuses a name that matches %s with name_taken', async (_case, name) => {
    const { update, stored } = await setUp();

    await expect(update(BANK.id, { name })).rejects.toMatchObject({ code: 'name_taken' });

    expect(await stored(BANK.id)).toEqual(BANK);
  });

  it.each([
    ['a deleted Account', 'Savings'],
    ["another User's Account", "Bea's cash"],
  ])('takes a name that matches only %s', async (_case, name) => {
    const { update } = await setUp();

    await expect(update(BANK.id, { name })).resolves.toMatchObject({ name });
  });
});

describe("changing an Account's opening balance", () => {
  it('adds a cancelling Posting and a new one to its opening, whose time never moves', async () => {
    const { update, stored, books, openingOf } = await setUp();
    const before = openingOf(CASH.id);

    const changed = await update(CASH.id, { openingBalance: 4000 });

    expect(changed).toEqual({
      id: CASH.id,
      name: 'Cash',
      balance: 4000,
      openingBalance: 4000,
      isDefault: false,
      isUntracked: false,
      closedAt: null,
    });
    const own = before.ledgerAccountId;
    const opposite = books.bookOf('ana')?.openingBalanceLedgerAccountId;
    const { postings, ...opening } = openingOf(CASH.id);
    expect(opening).toMatchObject({ id: before.id, openedOn: OPENED_ON });
    expect(postings.slice(0, 2)).toEqual(before.postings);
    expect(
      postings.slice(2).map(({ ledgerAccountId, amount }) => ({ ledgerAccountId, amount })),
    ).toEqual([
      { ledgerAccountId: own, amount: 0 },
      { ledgerAccountId: opposite, amount: 0 },
      { ledgerAccountId: own, amount: 4000 },
      { ledgerAccountId: opposite, amount: -4000 },
    ]);
    expect((await stored(CASH.id))?.openedAt).toEqual(OPENED_AT);
  });

  it('cancels the amount in force when it changes again', async () => {
    const { update, openingOf } = await setUp();

    await update(BANK.id, { openingBalance: 4000 });
    const changed = await update(BANK.id, { openingBalance: -250 });

    expect(changed).toMatchObject({ balance: -250, openingBalance: -250 });
    expect(openingOf(BANK.id).postings.map(({ amount }) => amount)).toEqual([
      ...[15000, -15000],
      ...[-15000, 15000, 4000, -4000],
      ...[-4000, 4000, -250, 250],
    ]);
  });

  it('adds nothing for the amount it has now, also after a change', async () => {
    const { update, openingOf } = await setUp();

    const unchanged = await update(BANK.id, { openingBalance: 15000 });
    expect(unchanged).toMatchObject({ openingBalance: 15000 });
    expect(openingOf(BANK.id).postings).toHaveLength(2);

    await update(BANK.id, { openingBalance: 4000 });
    await update(BANK.id, { openingBalance: 4000 });
    expect(openingOf(BANK.id).postings).toHaveLength(6);
  });

  it('changes that of a Closed Account', async () => {
    const { update } = await setUp();

    await expect(update(OLD_CARD.id, { openingBalance: 0 })).resolves.toMatchObject({
      balance: 0,
      openingBalance: 0,
      closedAt: CLOSED_AT,
    });
  });
});

describe('changing the name and the opening balance together', () => {
  it('changes both', async () => {
    const { update, stored } = await setUp();

    const changed = await update(CASH.id, { name: 'Wallet', openingBalance: 4000 });

    expect(changed).toMatchObject({ name: 'Wallet', balance: 4000, openingBalance: 4000 });
    expect(await stored(CASH.id)).toMatchObject({ name: 'Wallet' });
  });

  it('changes neither when the name is refused', async () => {
    const { update, stored, openingOf } = await setUp();

    const updating = update(CASH.id, { name: 'Bank', openingBalance: 4000 });

    await expect(updating).rejects.toMatchObject({ code: 'name_taken' });
    expect(await stored(CASH.id)).toEqual(CASH);
    expect(openingOf(CASH.id).postings).toHaveLength(2);
  });
});

describe('an Account that a User has no say over', () => {
  // A name that breaks a rule, so these show that the Account is checked first.
  const changes = [
    ['a rename', { name: 'Untracked' }],
    ['an opening balance', { openingBalance: 4000 }],
  ] as const;

  it.each(changes)(
    'refuses %s of Untracked money with untracked_money_restricted',
    async (_case, change) => {
      const { update } = await setUp();

      await expect(update('ana-untracked', change)).rejects.toMatchObject({
        code: 'untracked_money_restricted',
      });
    },
  );

  describe.each([
    ["another User's Account", 'bea-cash', 700],
    ['a deleted Account', DELETED.id, 500],
  ])('%s', (_owner, accountId, openingBalance) => {
    it.each(changes)('refuses %s as not found, and changes nothing', async (_case, change) => {
      const { update, openingOf } = await setUp();

      await expect(update(accountId, change)).rejects.toBeInstanceOf(NotFound);

      expect(openingOf(accountId).postings).toMatchObject([
        { amount: openingBalance },
        { amount: -openingBalance },
      ]);
    });
  });
});
