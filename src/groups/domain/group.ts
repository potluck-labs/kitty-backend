import type { Id } from '../../shared/ids.js';
import { matchKey } from '../../shared/match-key.js';

/** The name every Personal Group gets. */
export const PERSONAL_GROUP_NAME = 'Personal';

/** A User's place in one Group. */
export interface Member {
  readonly id: Id;
  readonly userId: Id;
  readonly name: string;
  readonly nameKey: string;
}

/** A set of people who record shared Transactions together. The aggregate root of the module. */
export interface Group {
  readonly id: Id;
  readonly name: string;
  /** The User Member who is the Group owner. */
  readonly ownerUserId: Id;
  /** Set only on a Personal Group, to its User. */
  readonly personalUserId: Id | null;
  readonly members: readonly Member[];
}

export interface NewPersonalGroup {
  readonly ids: { readonly group: Id; readonly member: Id };
  readonly userId: Id;
  /** The sender's first name in the Channel. The Member is named from it, and it isn't kept. */
  readonly firstName: string;
}

/** A User's Personal Group: they are its Group owner and its only Member. */
export function newPersonalGroup({ ids, userId, firstName }: NewPersonalGroup): Group {
  const name = memberName(firstName);
  return {
    id: ids.group,
    name: PERSONAL_GROUP_NAME,
    ownerUserId: userId,
    personalUserId: userId,
    members: [{ id: ids.member, userId, name, nameKey: matchKey(name) }],
  };
}

/** Leaves room for a suffix such as " 2" within the 64-character limit on Member names. */
const MAX_FIRST_NAME_LENGTH = 56;

/** The Member name when a first name gives no usable name. */
const FALLBACK_MEMBER_NAME = 'Member';

/**
 * A Member name from a first name, by steps 1 and 2 of the naming rule that the contract writes
 * under `POST /v1/memberships`: remove any `@` at the start and cut the name to 56 characters,
 * then use "Member" if the result has no letter or digit or matches `me`, which the bot reads as
 * the sender. Sign-up uses these steps too.
 */
export function memberName(firstName: string): string {
  // Characters are code points, as Postgres's `char_length` counts them.
  const name = Array.from(firstName.replace(/^@+/, '')).slice(0, MAX_FIRST_NAME_LENGTH).join('');
  const key = matchKey(name);
  return key === '' || key === 'me' ? FALLBACK_MEMBER_NAME : name;
}
