import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  countingRandom,
  fixedClock,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

function setUp() {
  const users = new InMemoryUsers();
  const clock = fixedClock(new Date('2026-12-21T09:00:00.000Z'));
  const random = countingRandom();
  const signUp = new SignUp(
    users,
    new GroupsFrontDesk(new InMemoryGroups(), clock, random),
    new LedgerFrontDesk(new InMemoryCategories(), new InMemoryBooks(), clock, random),
    passThroughUnitOfWork,
    [{ version: 1, markdown: 'Version 1' }],
    clock,
    random,
  );
  return {
    keepUsername: new KeepUsername(users, passThroughUnitOfWork),
    signUp: async (channelUserId: string, username: string | undefined): Promise<Id> =>
      (
        await signUp.execute({
          channel: 'telegram',
          channelUserId,
          username,
          noticeVersion: 1,
          firstName: 'X',
        })
      ).userId,
    usernameOf: async (userId: Id) =>
      (await users.findById(userId))?.channelIdentities[0]?.username,
  };
}

describe("keeping the actor's username", () => {
  it('moves a username off the Channel identity that had it in another case', async () => {
    const { keepUsername, signUp, usernameOf } = setUp();
    const ana = await signUp('1001', 'Ana');
    const bea = await signUp('1002', undefined);

    await keepUsername.execute({ channel: 'telegram', channelUserId: '1002', username: 'ana' });

    expect(await usernameOf(ana)).toBeNull();
    expect(await usernameOf(bea)).toBe('ana');
  });

  it('stores the username without the @', async () => {
    const { keepUsername, signUp, usernameOf } = setUp();
    const ana = await signUp('1001', undefined);

    await keepUsername.execute({ channel: 'telegram', channelUserId: '1001', username: '@ana' });

    expect(await usernameOf(ana)).toBe('ana');
  });

  it('does nothing for an actor with no User', async () => {
    const { keepUsername } = setUp();

    await expect(
      keepUsername.execute({ channel: 'telegram', channelUserId: '1001', username: 'ana' }),
    ).resolves.toBeUndefined();
  });
});
