import { describe, expect, it } from 'vitest';
import { NotFound } from '../../src/shared/refusals.js';
import { ReopenAccount } from '../../src/users/application/reopen-account.js';
import { type Account, newUser } from '../../src/users/domain/user.js';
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

function account(id: string, name: string, closedAt: Date | null = null): Account {
  const nameKey = name.toLowerCase().replaceAll(' ', '');
  return { id, name, nameKey, openedAt: OPENED_AT, closedAt };
}

/**
 * Ana, whose Default Account is Bank, at 15000. Cash at 0 and Old card at -32000 are Closed.
 * The opening balance of a Closed Account can change, so its balance is not always zero.
 */
async function setUp() {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const ledger = fakeLedger({ clock: fixedClock(OPENED_AT), random: countingRandom(), books });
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
    defaultAccountId: BANK.id,
    accounts: [...ana.accounts, BANK, CASH, OLD_CARD],
  });
  for (const [accountId, openingBalance] of [
    [BANK.id, 15000],
    [CASH.id, 0],
    [OLD_CARD.id, -32000],
  ] as const) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-12-21', openingBalance });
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
    const before = await stored('untracked');

    await expect(reopen('untracked')).resolves.toMatchObject({ isUntracked: true, closedAt: null });

    expect(await stored('untracked')).toEqual(before);
  });

  it("refuses a deleted Account, and one that isn't the User's, as not found", async () => {
    const { reopen, users } = await setUp();
    users.deleteAccount(CASH.id);

    await expect(reopen(CASH.id)).rejects.toThrow(NotFound);
    await expect(reopen('bea-cash')).rejects.toThrow(NotFound);
  });
});
