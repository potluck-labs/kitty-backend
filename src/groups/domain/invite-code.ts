import type { Random } from '../../shared/random.js';
import { randomCode } from './random-code.js';

/** A new Invite code. Anyone who has it can join the Group. */
export function newInviteCode(random: Random): string {
  return randomCode(random);
}
