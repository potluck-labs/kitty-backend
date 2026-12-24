import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';
import { overlap } from '../support/overlap.js';

/** Setting a time zone with the real database adapters, logged in as `kitty_app`. */
describe('setting a time zone against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  let unitOfWork: UnitOfWork;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(new Date('2026-12-21T09:00:00.000Z')) });
    users = backend.get(USER_REPOSITORY);
    unitOfWork = backend.get(UNIT_OF_WORK);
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

  describe('when the User has a new username in another request at the same time', () => {
    const request = { channel: 'telegram', username: 'cleo' } as const;

    async function expectBothKept(userId: Id) {
      const saved = await users.findById(userId);
      expect(saved?.timeZone).toBe('Europe/Lisbon');
      expect(saved?.channelIdentities[0]?.username).toBe('cleo');
    }

    it('keeps both when the username is saved last', async () => {
      const cleo = await signUp('9103');

      await overlap(
        backend,
        (pausing) =>
          new KeepUsername(pausing, unitOfWork).execute({ ...request, channelUserId: '9103' }),
        () => backend.get(SetTimeZone).execute({ userId: cleo, timeZone: 'Europe/Lisbon' }),
      );

      await expectBothKept(cleo);
    });

    it('keeps both when the username waited for the time zone', async () => {
      const cleo = await signUp('9104');

      await overlap(
        backend,
        (pausing) =>
          new SetTimeZone(pausing, unitOfWork).execute({
            userId: cleo,
            timeZone: 'Europe/Lisbon',
          }),
        () => backend.get(KeepUsername).execute({ ...request, channelUserId: '9104' }),
      );

      await expectBothKept(cleo);
    });
  });
});
