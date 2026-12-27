import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { Random } from '../../shared/random.js';
import { Conflict } from '../../shared/refusals.js';
import { chatLinkIn, type Group, GroupAlreadyLinked } from './group.js';
import { randomCode } from './random-code.js';

/** How long a Link code works: 1 hour. */
const LIFETIME_MS = 60 * 60 * 1000;

/** A single-use code that links a Group to a chat. A newer one for the same Group cancels it. */
export interface LinkCode {
  readonly code: string;
  readonly groupId: Id;
  /** From this moment on it no longer works. */
  readonly expiresAt: Date;
  /** When it linked a chat, or `null` while it hasn't. */
  readonly usedAt: Date | null;
}

export interface NewLinkCode {
  readonly group: Group;
  /** The Channel that asks. Only a chat that the Group has there refuses the code. */
  readonly channel: Channel;
  readonly now: Date;
  readonly random: Random;
}

/**
 * A new Link code for the Group. Refuses a Personal Group, which never has a chat, and a Group
 * that has a chat in the Channel already.
 */
export function newLinkCode({ group, channel, now, random }: NewLinkCode): LinkCode {
  if (group.personalUserId !== null) {
    throw new Conflict('personal_group_restricted', "A Personal Group can't be linked to a chat.");
  }
  if (chatLinkIn(group, channel) !== undefined) throw new GroupAlreadyLinked();
  return {
    code: randomCode(random),
    groupId: group.id,
    expiresAt: new Date(now.getTime() + LIFETIME_MS),
    usedAt: null,
  };
}

/**
 * The Link code after it links a chat at `now`. Refuses one that was used before, and one that has
 * expired.
 */
export function usedLinkCode(linkCode: LinkCode, now: Date): LinkCode {
  if (linkCode.usedAt !== null) {
    throw new Conflict('link_code_used', 'The Link code was used already.');
  }
  if (now >= linkCode.expiresAt) {
    throw new Conflict('link_code_expired', 'The Link code has expired.');
  }
  return { ...linkCode, usedAt: now };
}
