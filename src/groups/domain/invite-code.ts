import type { Random } from '../../shared/random.js';

/** 144 bits. A multiple of 3, so Base64 needs no padding. */
const INVITE_CODE_BYTES = 18;

/**
 * A new Invite code: 24 characters from `A-Z a-z 0-9 _ -`. Anyone who has it can join the Group,
 * so it must come from a secure random source.
 */
export function newInviteCode(random: Random): string {
  return Buffer.from(random.bytes(INVITE_CODE_BYTES)).toString('base64url');
}
