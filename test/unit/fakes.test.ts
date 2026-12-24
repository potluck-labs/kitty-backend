import { describe, expect, it } from 'vitest';
import { newUser } from '../../src/users/domain/user.js';
import { InMemoryUsers } from '../support/fakes.js';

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
});
