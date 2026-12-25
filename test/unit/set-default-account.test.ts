import { describe, expect, it } from 'vitest';
import { NotFound } from '../../src/shared/refusals.js';
import { SetDefaultAccount } from '../../src/users/application/set-default-account.js';
import { type Account, newUser, type User } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

/**
 * Ana, whose Default Account is Bank at 150. She has Cash at 40, and the Closed Account Old card.
 * Bea has Cash too, at 40.
 */
async function setUp() {
  const users = new InMemoryUsers();
  const ledger = fakeLedger({ clock: fixedClock(NOW), random: countingRandom() });
  const ana = user('ana', '1001');
  await users.add({
    ...ana,
    defaultAccountId: 'bank',
    accounts: [
      ...ana.accounts,
      account('bank', 'Bank'),
      account('cash', 'Cash'),
      account('old-card', 'Old card', NOW),
    ],
  });
  const bea = user('bea', '1002');
  await users.add({ ...bea, accounts: [...bea.accounts, account('bea-cash', 'Cash')] });
  for (const [userId, accountId, openingBalance] of [
    ['ana', 'bank', 15000],
    ['ana', 'cash', 4000],
    ['ana', 'old-card', 0],
    ['bea', 'bea-cash', 4000],
  ] as const) {
    await ledger.openAccount({ userId, accountId, openedOn: '2026-12-25', openingBalance });
  }
  const setDefaultAccount = new SetDefaultAccount(users, ledger, passThroughUnitOfWork);
  return {
    users,
    choose: (accountId: string) => setDefaultAccount.execute({ userId: 'ana', accountId }),
    defaultAccountId: async () => (await users.findById('ana'))?.defaultAccountId,
  };
}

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
    acceptedAt: NOW,
  });
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: NOW, closedAt };
}

describe('choosing the Default Account', () => {
  it('makes the chosen Account the Default Account', async () => {
    const { choose, defaultAccountId } = await setUp();

    await expect(choose('cash')).resolves.toEqual({
      id: 'cash',
      name: 'Cash',
      balance: 4000,
      openingBalance: 4000,
      isDefault: true,
      isUntracked: false,
      closedAt: null,
    });

    expect(await defaultAccountId()).toBe('cash');
  });

  it("refuses a deleted Account, and another User's, as not found", async () => {
    const { choose, defaultAccountId, users } = await setUp();
    users.deleteAccount('cash');

    await expect(choose('cash')).rejects.toThrow(NotFound);
    await expect(choose('bea-cash')).rejects.toThrow(NotFound);

    expect(await defaultAccountId()).toBe('bank');
  });

  it('refuses Untracked money', async () => {
    const { choose, defaultAccountId } = await setUp();

    await expect(choose('ana-untracked')).rejects.toMatchObject({
      code: 'untracked_money_restricted',
    });

    expect(await defaultAccountId()).toBe('bank');
  });

  it('refuses a Closed Account', async () => {
    const { choose, defaultAccountId } = await setUp();

    await expect(choose('old-card')).rejects.toMatchObject({ code: 'account_closed' });

    expect(await defaultAccountId()).toBe('bank');
  });
});
