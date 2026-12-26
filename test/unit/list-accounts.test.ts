import { describe, expect, it } from 'vitest';
import { ListAccounts } from '../../src/users/application/list-accounts.js';
import { type Account, newUser } from '../../src/users/domain/user.js';
import { countingRandom, fakeLedger, fixedClock, InMemoryUsers } from '../support/fakes.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Ana, whose Default Account is Bank, with these opening balances written in her Book. */
async function setUp(openingBalances: Record<string, number>) {
  const users = new InMemoryUsers();
  const ledger = fakeLedger({ clock: fixedClock(NOW), random: countingRandom() });
  const ana = newUser({
    ids: {
      user: 'ana',
      channelIdentity: 'ana-telegram',
      untrackedMoney: 'account-1',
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
    defaultAccountId: 'account-3',
    accounts: [
      ...ana.accounts,
      account('account-2', 'Savings', NOW),
      account('account-3', 'Bank'),
      account('account-4', 'Cash'),
    ],
  });
  users.deleteAccount('account-4');
  for (const [accountId, openingBalance] of Object.entries(openingBalances)) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-12-25', openingBalance });
  }
  const listAccounts = new ListAccounts(users, ledger);
  return (includeClosed: boolean) => listAccounts.execute({ userId: 'ana', includeClosed });
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: NOW, closedAt };
}

describe('the list of Accounts', () => {
  const untrackedMoney = {
    id: 'account-1',
    name: 'Untracked',
    balance: 0,
    openingBalance: null,
    isDefault: false,
    isUntracked: true,
    closedAt: null,
  };
  const bank = {
    id: 'account-3',
    name: 'Bank',
    balance: 15000,
    openingBalance: 15000,
    isDefault: true,
    isUntracked: false,
    closedAt: null,
  };
  const savings = {
    id: 'account-2',
    name: 'Savings',
    balance: 500,
    openingBalance: 500,
    isDefault: false,
    isUntracked: false,
    closedAt: NOW,
  };

  it('has the open Accounts, and the Closed ones when asked, but never a deleted one', async () => {
    const list = await setUp({ 'account-2': 500, 'account-3': 15000, 'account-4': 2000 });

    expect(await list(false)).toEqual([untrackedMoney, bank]);
    expect(await list(true)).toEqual([untrackedMoney, savings, bank]);
  });

  it('fails for an Account that lost its Postings, instead of showing it at 0', async () => {
    const list = await setUp({ 'account-2': 500 });

    await expect(list(false)).rejects.toThrow(
      'An Account other than Untracked money has no Postings.',
    );
  });
});
