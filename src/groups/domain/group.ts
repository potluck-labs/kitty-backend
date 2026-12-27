import type { Id } from '../../shared/ids.js';
import { matchKey } from '../../shared/match-key.js';
import { validNameKey } from '../../shared/name-rules.js';
import { LimitReached, NotFound, ValidationFailed } from '../../shared/refusals.js';

/** The name every Personal Group gets. The contract reserves it. */
export const PERSONAL_GROUP_NAME = 'Personal';

/** The most Groups a User is in. Their Personal Group counts, but ended Groups don't. */
const MAX_GROUPS = 50;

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

export interface NewGroup {
  readonly ids: { readonly group: Id; readonly member: Id };
  /** As the User typed it. */
  readonly name: string;
  /** The maker. */
  readonly userId: Id;
  /** Every Group that hasn't ended and where the maker is a current Member. */
  readonly currentGroups: readonly Group[];
}

/**
 * A Group that a User makes: they are its Group owner and its only Member, named as they are now
 * in their Personal Group. Throws a named error when the name breaks a rule or the User is in too
 * many Groups.
 */
export function newGroup({ ids, name, userId, currentGroups }: NewGroup): Group {
  checkGroupName(name);
  if (currentGroups.length >= MAX_GROUPS) throw new LimitReached('user_groups');
  const maker = personalMember(currentGroups, userId);
  return {
    id: ids.group,
    name,
    ownerUserId: userId,
    personalUserId: null,
    members: [{ id: ids.member, userId, name: maker.name, nameKey: maker.nameKey }],
  };
}

/** Refuses a name that breaks a rule. Group names need not be unique. */
function checkGroupName(name: string): void {
  if (validNameKey(name) === matchKey(PERSONAL_GROUP_NAME)) {
    throw new ValidationFailed([{ field: 'name', code: 'name_reserved' }]);
  }
}

/** The User's Member in their Personal Group, which is one of these Groups. */
function personalMember(currentGroups: readonly Group[], userId: Id): Member {
  const member = currentGroups
    .find((group) => group.personalUserId === userId)
    ?.members.find((candidate) => candidate.userId === userId);
  // Every User has a Personal Group for good, so this is a bug in the backend.
  if (member === undefined) throw new Error('The User is not a Member of a Personal Group.');
  return member;
}

/**
 * The Group, for a User who is a current Member of it. Throws `NotFound` for anyone else, and when
 * there is no Group, so the two look the same to them.
 */
export function groupOfMember(group: Group | undefined, userId: Id): Group {
  if (group === undefined || !group.members.some((member) => member.userId === userId)) {
    throw new NotFound();
  }
  return group;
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
