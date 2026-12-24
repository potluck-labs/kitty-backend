import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Clock } from '../../src/shared/clock.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AcceptNotice } from '../../src/users/application/accept-notice.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap } from '../support/overlap.js';

const SIGNED_UP_AT = new Date('2026-12-21T09:00:00.000Z');
const ACCEPTED_AT = new Date('2026-12-22T09:00:00.000Z');
const ACCEPTED_AGAIN_AT = new Date('2026-12-23T09:00:00.000Z');

/** Accepting a notice with the real database adapters, logged in as `kitty_app`. */
describe('accepting a notice against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  // The notices that ship. Each test adds version 2 to it, as a release with a newer notice would.
  const notices: PrivacyNotice[] = [{ version: 1, markdown: 'Version 1' }];
  let now = SIGNED_UP_AT;
  const clock: Clock = { now: () => new Date(now) };

  beforeAll(async () => {
    backend = await startBackend({ clock, notices });
    users = backend.get(USER_REPOSITORY);
  });

  afterEach(() => {
    notices.splice(1);
    now = SIGNED_UP_AT;
  });

  afterAll(async () => {
    await backend.stop();
  });

  it('Ana accepts a newer notice, and keeps the record of the one she signed up with', async () => {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '8001',
      username: 'ana',
      noticeVersion: 1,
      firstName: 'Ana',
    });
    notices.push({ version: 2, markdown: 'Version 2' });

    now = ACCEPTED_AT;
    await backend.get(AcceptNotice).execute({ userId, version: 2 });
    now = ACCEPTED_AGAIN_AT;
    await backend.get(AcceptNotice).execute({ userId, version: 2 });

    const ana = await users.findById(userId);
    expect(ana?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: SIGNED_UP_AT },
      { version: 2, acceptedAt: ACCEPTED_AT },
    ]);
  });

  it('keeps a time zone that another request sets at the same time', async () => {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '8002',
      username: 'bea',
      noticeVersion: 1,
      firstName: 'Bea',
    });
    notices.push({ version: 2, markdown: 'Version 2' });

    await overlap(
      backend,
      (pausing) =>
        new AcceptNotice(pausing, notices, clock, backend.get<UnitOfWork>(UNIT_OF_WORK)).execute({
          userId,
          version: 2,
        }),
      () => backend.get(SetTimeZone).execute({ userId, timeZone: 'Europe/Lisbon' }),
    );

    const bea = await users.findById(userId);
    expect(bea?.timeZone).toBe('Europe/Lisbon');
    expect(bea?.noticeAcceptances.map(({ version }) => version)).toEqual([1, 2]);
  });
});
