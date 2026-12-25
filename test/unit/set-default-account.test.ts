import { describe, expect, it } from 'vitest';
import { NotFound } from '../../src/shared/refusals.js';
import { SetDefaultAccount } from '../../src/users/application/set-default-account.js';
import { type Account, newUser } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Ana, whose Default Account is Bank at 150. She has Cash at 40, and the Closed Account Old card. */
async function setUp() {
  const users = new InMemoryUsers();
  const ledger = fakeLedger({ clock: fixedClock(NOW), random: countingRandom() });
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
    acceptedAt: NOW,
  });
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
  for (const [accountId, openingBalance] of [
    ['bank', 15000],
    ['cash', 4000],
    ['old-card', 0],
  ] as const) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-12-25', openingBalance });
  }
  const setDefaultAccount = new SetDefaultAccount(users, ledger, passThroughUnitOfWork);
  return {
    users,
    choose: (accountId: string) => setDefaultAccount.execute({ userId: 'ana', accountId }),
    defaultAccountId: async () => (await users.findById('ana'))?.defaultAccountId,
  };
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

  it("refuses a deleted Account, and one that isn't the User's, as not found", async () => {
    const { choose, defaultAccountId, users } = await setUp();
    users.deleteAccount('cash');

    await expect(choose('cash')).rejects.toThrow(NotFound);
    await expect(choose('bea-cash')).rejects.toThrow(NotFound);

    expect(await defaultAccountId()).toBe('bank');
  });

  it('refuses Untracked money', async () => {
    const { choose, defaultAccountId } = await setUp();

    await expect(choose('untracked')).rejects.toMatchObject({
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
