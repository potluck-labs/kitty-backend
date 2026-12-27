import type { Random } from '../../shared/random.js';

/** 144 bits. A multiple of 3, so Base64 needs no padding. */
const CODE_BYTES = 18;

/**
 * 24 characters from `A-Z a-z 0-9 _ -`, for a code that lets whoever has it do something. So it
 * must come from a secure random source.
 */
export function randomCode(random: Random): string {
  return Buffer.from(random.bytes(CODE_BYTES)).toString('base64url');
}
