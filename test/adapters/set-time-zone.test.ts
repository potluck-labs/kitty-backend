import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { changeUsername } from '../../src/users/domain/user.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';

/** Setting a time zone with the real database adapters, logged in as `kitty_app`. */
describe('setting a time zone against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(new Date('2026-12-21T09:00:00.000Z')) });
    users = backend.get(USER_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  async function signUp(channelUserId: string): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId,
      username: undefined,
      noticeVersion: 1,
      firstName: 'X',
    });
    return userId;
  }

  async function timeZoneOf(userId: Id): Promise<string | undefined> {
    return (await users.findById(userId))?.timeZone;
  }

  it('changes the time zone of only the User who sets it', async () => {
    const ana = await signUp('9101');
    const bea = await signUp('9102');

    await backend.get(SetTimeZone).execute({ userId: ana, timeZone: 'Europe/Lisbon' });

    expect(await timeZoneOf(ana)).toBe('Europe/Lisbon');
    expect(await timeZoneOf(bea)).toBe('Europe/Berlin');
  });

  it('keeps a new time zone when saving another change to a User loaded before it', async () => {
    const cleo = await signUp('9103');
    const loadedBefore = await users.findById(cleo);
    if (loadedBefore === undefined) throw new Error('Cleo was not signed up.');

    await backend.get(SetTimeZone).execute({ userId: cleo, timeZone: 'Europe/Lisbon' });
    // As keeping the username does, in a request that loaded Cleo before the time zone changed.
    const renamed = changeUsername(loadedBefore, 'telegram', '9103', 'cleo');
    await backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(() => users.save(renamed));

    const saved = await users.findById(cleo);
    expect(saved?.timeZone).toBe('Europe/Lisbon');
    expect(saved?.channelIdentities[0]?.username).toBe('cleo');
  });
});
