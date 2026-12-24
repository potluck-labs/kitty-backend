import { describe, expect, it } from 'vitest';
import { newUser } from '../../src/users/domain/user.js';
import { InMemoryUsers } from '../support/fakes.js';

const SIGNED_UP_AT = new Date('2026-12-21T09:00:00.000Z');
const LATER = new Date('2026-12-22T09:00:00.000Z');

describe('the fake user repository', () => {
  // The adapter inserts only the records that aren't there yet.
  it('keeps an accepted notice record that is already there, and adds a new one', async () => {
    const users = new InMemoryUsers();
    const ana = newUser({
      ids: {
        user: 'ana',
        channelIdentity: 'ana-telegram',
        untrackedMoney: 'untracked-money',
        personalGroup: 'personal',
      },
      channel: 'telegram',
      channelUserId: '1001',
      username: 'ana',
      noticeVersion: 1,
      acceptedAt: SIGNED_UP_AT,
    });
    await users.add(ana);

    await users.save({
      ...ana,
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
});
