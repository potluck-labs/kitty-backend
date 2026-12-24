import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';

/** Keeping the actor's latest username with the real database adapters, as `kitty_app`. */
describe('keeping a username against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(new Date('2026-12-21T09:00:00.000Z')) });
    users = backend.get(USER_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  function signUp(channelUserId: string, username: string | undefined): Promise<Id> {
    return backend
      .get(SignUp)
      .execute({ channel: 'telegram', channelUserId, username, noticeVersion: 1, firstName: 'X' })
      .then((signedUp) => signedUp.userId);
  }

  async function usernameOf(userId: Id): Promise<string | null | undefined> {
    return (await users.findById(userId))?.channelIdentities[0]?.username;
  }

  it('moves a username off the Channel identity that had it in another case', async () => {
    const ana = await signUp('9001', 'Ana');
    const bea = await signUp('9002', undefined);

    await backend.get(KeepUsername).execute({
      channel: 'telegram',
      channelUserId: '9002',
      username: 'ana',
    });

    expect(await usernameOf(ana)).toBeNull();
    expect(await usernameOf(bea)).toBe('ana');
  });

  it('does not take a username back when saving a User loaded before someone else took it', async () => {
    const cleo = await signUp('9003', 'cleo');
    const dan = await signUp('9004', undefined);
    const loadedBefore = await users.findById(cleo);
    if (loadedBefore === undefined) throw new Error('Cleo was not signed up.');

    await backend.get(KeepUsername).execute({
      channel: 'telegram',
      channelUserId: '9004',
      username: 'cleo',
    });
    // Such as accepting a notice, which loaded Cleo before Dan took the username.
    await backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(() => users.save(loadedBefore));

    expect(await usernameOf(cleo)).toBeNull();
    expect(await usernameOf(dan)).toBe('cleo');
  });
});
