import { describe, expect, it } from 'vitest';
import { NotFound } from '../../src/shared/refusals.js';
import { ReopenAccount } from '../../src/users/application/reopen-account.js';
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
const CLOSED_AT = new Date('2026-12-23T09:00:00.000Z');

const BANK = account('bank', 'Bank');
const CASH = account('cash', 'Cash', CLOSED_AT);
const OLD_CARD = account('old-card', 'Old card', CLOSED_AT);
const BEAS_CASH = account('bea-cash', 'Cash', CLOSED_AT);

/** A User as sign-up creates them, so with only Untracked money. */
function user(id: string, channelUserId: string): User {
  return newUser({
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
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  const nameKey = name.toLowerCase().replaceAll(' ', '');
  return { id, name, nameKey, openedAt: OPENED_AT, closedAt };
}

/**
 * Ana, whose Default Account is Bank, at 15000. Cash at 0 and Old card at -32000 are Closed.
 * The opening balance of a Closed Account can change, so its balance is not always zero. Bea's
 * Cash at 0 is Closed too.
 */
async function setUp() {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const ledger = fakeLedger({ clock: fixedClock(OPENED_AT), random: countingRandom(), books });
  const ana = user('ana', '1001');
  await users.add({
    ...ana,
    defaultAccountId: BANK.id,
    accounts: [...ana.accounts, BANK, CASH, OLD_CARD],
  });
  const bea = user('bea', '1002');
  await users.add({ ...bea, accounts: [...bea.accounts, BEAS_CASH] });
  for (const [userId, accountId, openingBalance] of [
    ['ana', BANK.id, 15000],
    ['ana', CASH.id, 0],
    ['ana', OLD_CARD.id, -32000],
    ['bea', BEAS_CASH.id, 0],
  ] as const) {
    await ledger.openAccount({ userId, accountId, openedOn: '2026-12-21', openingBalance });
  }
  const reopenAccount = new ReopenAccount(users, ledger, passThroughUnitOfWork);
  return {
    users,
    reopen: (accountId: string) => reopenAccount.execute({ userId: 'ana', accountId }),
    /** Every Account's opening with its Postings. */
    openings: () => structuredClone(books.allOpenings()),
    stored: async (id: string) =>
      (await users.findById('ana'))?.accounts.find((candidate) => candidate.id === id),
  };
}

describe('reopening an Account', () => {
  it('opens a Closed Account with its name, opening balance, and Postings unchanged', async () => {
    const { openings, reopen, stored } = await setUp();
    const openingsBefore = openings();

    await expect(reopen(OLD_CARD.id)).resolves.toEqual({
      id: 'old-card',
      name: 'Old card',
      balance: -32000,
      openingBalance: -32000,
      isDefault: false,
      isUntracked: false,
      closedAt: null,
    });

    expect(await stored(OLD_CARD.id)).toEqual({ ...OLD_CARD, closedAt: null });
    expect(await stored(CASH.id)).toEqual(CASH);
    expect(openings()).toEqual(openingsBefore);
  });

  it('changes nothing on an Account that is open already', async () => {
    const { reopen, stored } = await setUp();

    await expect(reopen(BANK.id)).resolves.toEqual({
      id: 'bank',
      name: 'Bank',
      balance: 15000,
      openingBalance: 15000,
      isDefault: true,
      isUntracked: false,
      closedAt: null,
    });

    expect(await stored(BANK.id)).toEqual(BANK);
  });

  // It never closes, so it is always open already.
  it('changes nothing on Untracked money', async () => {
    const { reopen, stored } = await setUp();
    const before = await stored('ana-untracked');

    await expect(reopen('ana-untracked')).resolves.toMatchObject({
      isUntracked: true,
      closedAt: null,
    });

    expect(await stored('ana-untracked')).toEqual(before);
  });

  it("refuses a deleted Account, and another User's, as not found", async () => {
    const { reopen, users } = await setUp();
    users.deleteAccount(CASH.id);

    await expect(reopen(CASH.id)).rejects.toThrow(NotFound);
    await expect(reopen(BEAS_CASH.id)).rejects.toThrow(NotFound);
  });
});
