import { describe, expect, it } from 'vitest';
import { currentNotice, isCurrentNotice } from '../../src/users/domain/privacy-notice.js';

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
