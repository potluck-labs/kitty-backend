import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { ValidationFailed } from '../../src/shared/refusals.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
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

/** Ana signs up, which puts her in `Europe/Berlin`. */
async function anaSignedUp() {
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
  const { userId } = await signUp.execute({
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    firstName: 'Ana',
  });
  return {
    userId,
    setTimeZone: new SetTimeZone(users, passThroughUnitOfWork),
    timeZoneOfAna: async () => (await users.findById(userId))?.timeZone,
  };
}

describe('setting a time zone', () => {
  it.each([
    'Europe/Lisbon',
    'America/Argentina/Buenos_Aires',
    // `Intl` resolves it to `Europe/Kiev`.
    'Europe/Kyiv',
    // A name, not an offset.
    'Etc/GMT+1',
  ])('stores %s as sent', async (timeZone) => {
    const { userId, setTimeZone, timeZoneOfAna } = await anaSignedUp();

    await setTimeZone.execute({ userId, timeZone });

    expect(await timeZoneOfAna()).toBe(timeZone);
  });

  it.each([
    ['a name that is no time zone', 'Mars/Olympus'],
    ['an empty string', ''],
    ['an offset', '+01:00'],
    ['an offset west of UTC', '-05:30'],
    ['an offset with no colon', '+0100'],
    ['an offset of only hours', '+01'],
    // `Intl` takes the minus sign U+2212 as it takes a hyphen.
    ['an offset with a minus sign', '\u221205:30'],
  ])('refuses %s with time_zone_unknown', async (_case, timeZone) => {
    const { userId, setTimeZone, timeZoneOfAna } = await anaSignedUp();

    const setting = setTimeZone.execute({ userId, timeZone });

    await expect(setting).rejects.toBeInstanceOf(ValidationFailed);
    await expect(setting).rejects.toMatchObject({
      errors: [{ field: 'time_zone', code: 'time_zone_unknown' }],
    });
    expect(await timeZoneOfAna()).toBe('Europe/Berlin');
  });
});
