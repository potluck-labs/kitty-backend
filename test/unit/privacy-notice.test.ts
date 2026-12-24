import { describe, expect, it } from 'vitest';
import { currentNotice, isCurrentNotice } from '../../src/users/domain/privacy-notice.js';
import { newUser, noticeToAccept, type User } from '../../src/users/domain/user.js';
import { uuidv7 } from '../support/ids.js';

describe('currentNotice', () => {
  it('is the notice with the highest version, whatever order they come in', () => {
    const notices = [
      { version: 2, markdown: 'Two' },
      { version: 10, markdown: 'Ten' },
      { version: 1, markdown: 'One' },
    ];

    expect(currentNotice(notices)).toEqual({ version: 10, markdown: 'Ten' });
  });

  it('refuses an empty list, so the backend never runs without a notice', () => {
    expect(() => currentNotice([])).toThrow('There is no privacy notice.');
  });
});

describe('isCurrentNotice', () => {
  const notices = [
    { version: 1, markdown: 'One' },
    { version: 2, markdown: 'Two' },
  ];

  it.each([
    [2, true],
    [1, false],
    [3, false],
  ])('version %i is current: %s', (version, expected) => {
    expect(isCurrentNotice(notices, version)).toBe(expected);
  });
});

describe('noticeToAccept', () => {
  const notices = [
    { version: 1, markdown: 'One' },
    { version: 2, markdown: 'Two' },
  ];
  const acceptedAt = new Date('2026-12-01T00:00:00Z');
  const userWhoAccepted = (...versions: number[]): User => ({
    ...newUser({
      ids: {
        user: uuidv7(),
        channelIdentity: uuidv7(),
        untrackedMoney: uuidv7(),
        personalGroup: uuidv7(),
      },
      channel: 'telegram',
      channelUserId: '1001',
      username: undefined,
      noticeVersion: 1,
      acceptedAt,
    }),
    noticeAcceptances: versions.map((version) => ({ version, acceptedAt })),
  });

  it('is nothing for a User whose latest accepted version is the one in force', () => {
    expect(noticeToAccept(userWhoAccepted(1, 2), notices)).toBeUndefined();
  });

  it('is the version in force for a User who accepted only an older one', () => {
    expect(noticeToAccept(userWhoAccepted(1), notices)).toBe(2);
  });

  it('is the version in force for a User with no accepted notice', () => {
    expect(noticeToAccept(userWhoAccepted(), notices)).toBe(2);
  });
});
