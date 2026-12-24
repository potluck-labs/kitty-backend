import { describe, expect, it } from 'vitest';
import { NotFound } from '../../src/shared/refusals.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { type Account, newUser } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const OPENED_AT = new Date('2026-12-21T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');
const LATER = new Date('2026-12-26T09:00:00.000Z');

/** Ana, whose Default Account is Bank, with these opening balances written in her Book. */
async function setUp(openingBalances: Record<string, number>, cashClosedAt: Date | null = null) {
  let now = NOW;
  const clock = { now: () => new Date(now) };
  const users = new InMemoryUsers();
  const ledger = fakeLedger({ clock: fixedClock(OPENED_AT), random: countingRandom() });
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
    accounts: [...ana.accounts, account('bank', 'Bank'), account('cash', 'Cash', cashClosedAt)],
  });
  for (const [accountId, openingBalance] of Object.entries(openingBalances)) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-12-21', openingBalance });
  }
  const closeAccount = new CloseAccount(users, ledger, passThroughUnitOfWork, clock);
  return {
    users,
    close: (accountId: string) => closeAccount.execute({ userId: 'ana', accountId }),
    setClock: (to: Date) => (now = to),
    stored: async (id: string) =>
      (await users.findById('ana'))?.accounts.find((candidate) => candidate.id === id),
  };
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: OPENED_AT, closedAt };
}

describe('closing an Account', () => {
  it('sets when it closed, and keeps its name', async () => {
    const { close, stored } = await setUp({ cash: 0 });

    await expect(close('cash')).resolves.toEqual({
      id: 'cash',
      name: 'Cash',
      balance: 0,
      openingBalance: 0,
      isDefault: false,
      isUntracked: false,
      closedAt: NOW,
    });

    expect(await stored('cash')).toEqual(account('cash', 'Cash', NOW));
    expect(await stored('bank')).toEqual(account('bank', 'Bank'));
  });

  it('keeps the first closing time when it is closed again', async () => {
    const { close, setClock, stored } = await setUp({ cash: 0 });
    await close('cash');
    setClock(LATER);

    await expect(close('cash')).resolves.toMatchObject({ closedAt: NOW });

    expect(await stored('cash')).toMatchObject({ closedAt: NOW });
  });

  // The opening balance of a Closed Account can change, so its balance is not always zero.
  it('changes nothing on a Closed Account whose balance is no longer zero', async () => {
    const { close, stored } = await setUp({ cash: 500 }, OPENED_AT);

    await expect(close('cash')).resolves.toMatchObject({ balance: 500, closedAt: OPENED_AT });

    expect(await stored('cash')).toMatchObject({ closedAt: OPENED_AT });
  });

  // Each one also breaks the rules after its own, except the last, so this holds the order too.
  it.each([
    ['Untracked money', 'untracked', 'untracked_money_restricted'],
    ['the Default Account', 'bank', 'default_account'],
    ['an Account above zero', 'cash', 'account_not_empty'],
  ])('refuses %s', async (_case, id, code) => {
    const { close, stored } = await setUp({ untracked: 4000, bank: 4000, cash: 4000 });

    await expect(close(id)).rejects.toMatchObject({ code });

    expect(await stored(id)).toMatchObject({ closedAt: null });
  });

  it('refuses an Account below zero', async () => {
    const { close } = await setUp({ cash: -4000 });

    await expect(close('cash')).rejects.toMatchObject({ code: 'account_not_empty' });
  });

  it("refuses a deleted Account, and one that isn't the User's, as not found", async () => {
    const { close, users } = await setUp({ cash: 0 });
    users.deleteAccount('cash');

    await expect(close('cash')).rejects.toThrow(NotFound);
    await expect(close('bea-cash')).rejects.toThrow(NotFound);
  });
});
