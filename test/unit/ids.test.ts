import { describe, expect, it } from 'vitest';
import { newId } from '../../src/shared/ids.js';
import { fixedClock } from '../support/fakes.js';

describe('newId', () => {
  it('is a UUIDv7 that starts with the time in milliseconds and keeps the random bits', () => {
    // 2026-12-17T10:00:00.000Z is 0x1a28371c100 ms after the epoch.
    const clock = fixedClock(new Date('2026-12-17T10:00:00.000Z'));
    const random = { bytes: (length: number) => new Uint8Array(length).fill(0xff) };

    expect(newId(clock, random)).toBe('01a28371-c100-7fff-bfff-ffffffffffff');
  });
});
