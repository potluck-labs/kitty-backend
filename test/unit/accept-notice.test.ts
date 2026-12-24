import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { Clock } from '../../src/shared/clock.js';
import { ValidationFailed } from '../../src/shared/refusals.js';
import { AcceptNotice } from '../../src/users/application/accept-notice.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import {
  countingRandom,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const SIGNED_UP_AT = new Date('2026-12-21T09:00:00.000Z');
const ACCEPTED_AT = new Date('2026-12-22T09:00:00.000Z');
const ACCEPTED_AGAIN_AT = new Date('2026-12-23T09:00:00.000Z');

/** Ana signs up under notice version 1, then version 2 ships. The clock is the test's to move. */
async function anaSignedUpUnderVersion1() {
  const users = new InMemoryUsers();
  const notices: PrivacyNotice[] = [{ version: 1, markdown: 'Version 1' }];
  const time = { now: SIGNED_UP_AT };
  const clock: Clock = { now: () => new Date(time.now) };
  const random = countingRandom();
  const signUp = new SignUp(
    users,
    new GroupsFrontDesk(new InMemoryGroups(), clock, random),
    new LedgerFrontDesk(new InMemoryCategories(), new InMemoryBooks(), clock, random),
    passThroughUnitOfWork,
    notices,
    clock,
    random,
  );
  const { userId } = await signUp.execute({
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    firstName: 'Ana',
  });
  notices.push({ version: 2, markdown: 'Version 2' });
  return {
    users,
    userId,
    time,
    acceptNotice: new AcceptNotice(users, notices, clock, passThroughUnitOfWork),
  };
}

describe('accepting a notice', () => {
  it('stores the accepted notice record with the time it was accepted', async () => {
    const { users, userId, time, acceptNotice } = await anaSignedUpUnderVersion1();

    time.now = ACCEPTED_AT;
    await acceptNotice.execute({ userId, version: 2 });

    expect((await users.findById(userId))?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: SIGNED_UP_AT },
      { version: 2, acceptedAt: ACCEPTED_AT },
    ]);
  });

  it('keeps the first time when the User accepts the same version again', async () => {
    const { users, userId, time, acceptNotice } = await anaSignedUpUnderVersion1();

    time.now = ACCEPTED_AT;
    await acceptNotice.execute({ userId, version: 2 });
    time.now = ACCEPTED_AGAIN_AT;
    await acceptNotice.execute({ userId, version: 2 });

    expect((await users.findById(userId))?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: SIGNED_UP_AT },
      { version: 2, acceptedAt: ACCEPTED_AT },
    ]);
  });

  it('refuses a version that is no longer in force with notice_version_outdated', async () => {
    const { users, userId, acceptNotice } = await anaSignedUpUnderVersion1();

    const accepting = acceptNotice.execute({ userId, version: 1 });

    await expect(accepting).rejects.toBeInstanceOf(ValidationFailed);
    await expect(accepting).rejects.toMatchObject({
      errors: [{ field: 'version', code: 'notice_version_outdated' }],
    });
    expect((await users.findById(userId))?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: SIGNED_UP_AT },
    ]);
  });
});
