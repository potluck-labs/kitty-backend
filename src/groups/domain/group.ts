import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { matchKey } from '../../shared/match-key.js';
import { cutToNameLength, validNameKey } from '../../shared/name-rules.js';
import {
  Conflict,
  LimitReached,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../../shared/refusals.js';
import { canBeStoredAsSent } from '../../shared/stored-text.js';

/** The name every Personal Group gets. The contract reserves it. */
export const PERSONAL_GROUP_NAME = 'Personal';

/** The name of a Group made from a chat whose title gives no usable name. */
const FALLBACK_GROUP_NAME = 'Group chat';

/** The match key of `me`, which the bot reads as the sender, so no Member has a name with it. */
const ME_KEY = 'me';

/** The most Groups a User is in. Their Personal Group counts, but ended Groups don't. */
const MAX_GROUPS = 50;

/** The most current Members a Group has. */
const MAX_MEMBERS = 50;

/** A person's place in one Group. Only a Placeholder Member has no `userId`. */
export type Member = UserMember | PlaceholderMember;

interface NamedMember {
  readonly id: Id;
  readonly name: string;
  readonly nameKey: string;
}

/** A Member with a User behind it. */
export interface UserMember extends NamedMember {
  readonly userId: Id;
}

/** A Member with no User behind it (ADR 0011). */
export interface PlaceholderMember extends NamedMember {
  readonly userId: null;
  /** Its own Untracked money (ADR 0012), an Account that the users module keeps. */
  readonly untrackedMoneyId: Id;
}

/** The link between a Group and its Channel chat in one Channel. */
export interface ChatLink {
  readonly channel: Channel;
  /** The Channel's own id for the chat. It can change, so it never identifies the link. */
  readonly chatId: string;
  /** The chat's title when it was linked. */
  readonly title: string;
}

/** A set of people who record shared Transactions together. The aggregate root of the module. */
export interface Group {
  readonly id: Id;
  readonly name: string;
  /** The User Member who is the Group owner. */
  readonly ownerUserId: Id;
  /** Set only on a Personal Group, to its User. */
  readonly personalUserId: Id | null;
  /** The code that many people can join with. `null` only on a Personal Group. */
  readonly inviteCode: string | null;
  readonly members: readonly Member[];
  /** At most one for each Channel. A Personal Group never has one. */
  readonly chatLinks: readonly ChatLink[];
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
    inviteCode: null,
    members: [{ id: ids.member, userId, name, nameKey: matchKey(name) }],
    chatLinks: [],
  };
}

export interface NewGroup {
  readonly ids: { readonly group: Id; readonly member: Id };
  readonly inviteCode: string;
  /** As the User typed it, or from `groupNameFromTitle`. */
  readonly name: string;
  /** The chat it is made from, or `null` for none. */
  readonly chatLink: ChatLink | null;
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
export function newGroup(request: NewGroup): Group {
  const { ids, inviteCode, name, chatLink, userId, currentGroups } = request;
  checkGroupName(name);
  checkRoomForAnotherGroup(currentGroups);
  const maker = personalMember(currentGroups, userId);
  return {
    id: ids.group,
    name,
    ownerUserId: userId,
    personalUserId: null,
    inviteCode,
    members: [{ id: ids.member, userId, name: maker.name, nameKey: maker.nameKey }],
    chatLinks: chatLink === null ? [] : [chatLink],
  };
}

/**
 * The name of a Group made from a chat with this title: the title, cut to the most characters a
 * name has. It is "Group chat", the fallback, when what is left is no name a Group can have.
 * Throws `ValidationFailed` for a title that can't be stored as it was sent.
 */
export function groupNameFromTitle(title: string): { name: string; isFallback: boolean } {
  if (!canBeStoredAsSent(title)) {
    throw new ValidationFailed([{ field: 'title', code: 'name_invalid' }]);
  }
  const name = cutToNameLength(title);
  const key = matchKey(name);
  return key === '' || key === matchKey(PERSONAL_GROUP_NAME)
    ? { name: FALLBACK_GROUP_NAME, isFallback: true }
    : { name, isFallback: false };
}

/** The chat has a link to a Group already. Becomes `409 chat_already_linked`. */
export class ChatAlreadyLinked extends Conflict {
  constructor() {
    super('chat_already_linked', 'The chat is already linked to a Group.');
    this.name = 'ChatAlreadyLinked';
  }
}

/** The Group has a chat in this Channel already. Becomes `409 group_already_linked`. */
export class GroupAlreadyLinked extends Conflict {
  constructor() {
    super('group_already_linked', 'The Group already has a chat.');
    this.name = 'GroupAlreadyLinked';
  }
}

/** Refuses a User who is already in as many Groups as they can be. */
function checkRoomForAnotherGroup(currentGroups: readonly Group[]): void {
  if (currentGroups.length >= MAX_GROUPS) throw new LimitReached('user_groups');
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
  return groupAndMember(group, userId).group;
}

/** The same as `groupOfMember`, with the User's own Member in the Group. */
export function groupAndMember(
  group: Group | undefined,
  userId: Id,
): { group: Group; member: Member } {
  const member = group && memberOf(group, userId);
  if (group === undefined || member === undefined) throw new NotFound();
  return { group, member };
}

/**
 * The Member who links a chat to the Group or unlinks it. Any current Member can. Throws
 * `NotPermitted` for anyone else, and not `NotFound`, because the Link code or the chat already
 * told them that there is a Group.
 */
export function memberWhoLinksOrUnlinks(group: Group, userId: Id): Member {
  const member = memberOf(group, userId);
  if (member === undefined) throw new NotPermitted();
  return member;
}

/** The User's own Member in the Group, or undefined when they are no current Member of it. */
function memberOf(group: Group, userId: Id): Member | undefined {
  return group.members.find((member) => member.userId === userId);
}

/** The Group's link to a chat in this Channel, or undefined when it has none there. */
export function chatLinkIn(group: Group, channel: Channel): ChatLink | undefined {
  // A string, because the lint rule sees that the only Channel always equals itself.
  const wanted: string = channel;
  return group.chatLinks.find((link) => link.channel === wanted);
}

/** The same as `chatLinkIn`, for a Group that was found by its chat in this Channel. */
function knownChatLinkIn(group: Group, channel: Channel): ChatLink {
  const link = chatLinkIn(group, channel);
  // The Group was found by its chat, so this is a bug in the backend.
  if (link === undefined) throw new Error('The Group has no chat in this Channel.');
  return link;
}

/** The Group with one more chat. Throws `GroupAlreadyLinked` when it has one in that Channel. */
export function withChatLink(group: Group, link: ChatLink): Group {
  // A Personal Group gets no Link code, so this is a bug in the backend.
  if (group.personalUserId !== null) throw new Error('A Personal Group never has a chat.');
  if (chatLinkIn(group, link.channel) !== undefined) throw new GroupAlreadyLinked();
  return { ...group, chatLinks: [...group.chatLinks, link] };
}

/** The Group with no chat in this Channel, and the link that it had there. */
export function withoutChatLink(group: Group, channel: Channel): { group: Group; link: ChatLink } {
  const link = knownChatLinkIn(group, channel);
  const chatLinks = group.chatLinks.filter((other) => other !== link);
  return { group: { ...group, chatLinks }, link };
}

/** The Group whose chat in this Channel has a new id. It is the same chat, so its title stays. */
export function withNewChatId(group: Group, channel: Channel, newChatId: string): Group {
  const link = knownChatLinkIn(group, channel);
  const chatLinks = group.chatLinks.map((other) =>
    other === link ? { ...link, chatId: newChatId } : other,
  );
  return { ...group, chatLinks };
}

/** Refuses a Personal Group with this message. Becomes `409 personal_group_restricted`. */
export function refusePersonalGroup(group: Group, message: string): void {
  if (group.personalUserId !== null) throw new Conflict('personal_group_restricted', message);
}

/**
 * The Group with another name. Refuses a Personal Group, which keeps the name it was made with,
 * whatever the new name is. Throws a named error when the name breaks a rule.
 */
export function withName(group: Group, name: string): Group {
  refusePersonalGroup(group, "A Personal Group can't be renamed.");
  checkGroupName(name);
  return { ...group, name };
}

/** The Group's Invite code. Refuses a Personal Group, which no one else can join. */
export function inviteCodeOf(group: Group): string {
  refusePersonalGroup(group, 'A Personal Group has no Invite code.');
  // Every other Group is made with a code, so this is a bug in the backend.
  if (group.inviteCode === null) throw new Error('The Group has no Invite code.');
  return group.inviteCode;
}

/** Someone who joins a Group. The Member is named from their names, which aren't kept. */
export interface NewMember {
  readonly id: Id;
  readonly userId: Id;
  /** The sender's first name in the Channel. */
  readonly firstName: string;
  /** The first letter of their last name, or `null` when they have none. */
  readonly lastInitial: string | null;
  /** Every Group that hasn't ended and where they are a current Member. */
  readonly currentGroups: readonly Group[];
}

/**
 * The Group with this User as one more Member. Throws a named error when they are a Member
 * already, are in too many Groups, or the Group is full.
 */
export function withNewMember(
  group: Group,
  { id, userId, firstName, lastInitial, currentGroups }: NewMember,
): { group: Group; member: Member } {
  if (group.members.some((member) => member.userId === userId)) {
    throw new Conflict('already_member', 'The User is already a Member of the Group.');
  }
  checkRoomForAnotherGroup(currentGroups);
  checkRoomForAnotherMember(group);
  const name = freeMemberName(group, memberName(firstName), lastInitial);
  const member = { id, userId, name, nameKey: matchKey(name) };
  return { group: { ...group, members: [...group.members, member] }, member };
}

/** Someone with no User whom a Member adds to a Group. */
export interface NewPlaceholderMember {
  readonly id: Id;
  /** The id of the Untracked money it gets. */
  readonly untrackedMoneyId: Id;
  /** The name as the User typed it. */
  readonly name: string;
}

/**
 * The Group with one more Placeholder Member. Refuses a Personal Group, whatever the name is.
 * Throws a named error when the name breaks a rule or is taken, or the Group is full.
 */
export function withPlaceholderMember(
  group: Group,
  { id, untrackedMoneyId, name }: NewPlaceholderMember,
): { group: Group; member: PlaceholderMember } {
  refusePersonalGroup(group, 'A Personal Group has only one Member.');
  const nameKey = typedMemberNameKey(name);
  checkMemberNameIsFree(nameKey, group.members);
  checkRoomForAnotherMember(group);
  const member = { id, userId: null, untrackedMoneyId, name, nameKey };
  return { group: { ...group, members: [...group.members, member] }, member };
}

export interface MemberRename {
  /** The User who renames the Member, who is a current Member of the Group. */
  readonly userId: Id;
  readonly memberId: Id;
  /** The name as the User typed it. */
  readonly name: string;
}

/**
 * The Group with another name for one of its Members. A User renames only themselves, and any
 * Member renames a Placeholder Member. Throws `NotFound` when the Group has no such Member,
 * `NotPermitted` for another User's, and then a named error when the name breaks a rule or is
 * taken. The Member's own name now doesn't count as taken, so "Ben" can become "BEN".
 */
export function withMemberName(
  group: Group,
  { userId, memberId, name }: MemberRename,
): { group: Group; member: Member } {
  const found = group.members.find(({ id }) => id === memberId);
  if (found === undefined) throw new NotFound();
  if (found.userId !== null && found.userId !== userId) throw new NotPermitted();
  const nameKey = typedMemberNameKey(name);
  checkMemberNameIsFree(
    nameKey,
    group.members.filter((other) => other !== found),
  );
  const member = { ...found, name, nameKey };
  const members = group.members.map((other) => (other === found ? member : other));
  return { group: { ...group, members }, member };
}

/** Refuses a name whose match key one of these Members has. */
function checkMemberNameIsFree(nameKey: string, members: readonly Member[]): void {
  if (members.some((member) => member.nameKey === nameKey)) {
    throw new Conflict('name_taken', 'Another Member of the Group has a name that matches.');
  }
}

/** Refuses one more Member in a Group that is full. Placeholder Members count too. */
function checkRoomForAnotherMember(group: Group): void {
  if (group.members.length >= MAX_MEMBERS) throw new LimitReached('group_members');
}

/**
 * The match key of a Member name as a User typed it. Throws `ValidationFailed` when the name
 * breaks a rule. The bot reads `me` as the sender, and a name after `@` as a username.
 */
function typedMemberNameKey(name: string): string {
  const key = validNameKey(name);
  if (key === ME_KEY || name.startsWith('@')) {
    throw new ValidationFailed([{ field: 'name', code: 'name_reserved' }]);
  }
  return key;
}

/** Whether one of these other Groups has a name that matches the Group's. */
export function sharesNameWithOneOf(group: Group, others: readonly Group[]): boolean {
  const key = matchKey(group.name);
  return others.some((other) => matchKey(other.name) === key);
}

/**
 * Step 3 of the naming rule under `POST /v1/memberships`: the first of "Ben", "Ben N.", "Ben 2",
 * "Ben 3", and so on that matches no current Member's name.
 */
function freeMemberName(group: Group, name: string, lastInitial: string | null): string {
  const taken = new Set(group.members.map((member) => member.nameKey));
  const isFree = (candidate: string) => !taken.has(matchKey(candidate));
  if (isFree(name)) return name;
  const withInitial = `${name} ${lastInitial}.`;
  if (lastInitial !== null && isFree(withInitial)) return withInitial;
  // It ends, because each number gives another match key and the Group has few Members.
  let number = 2;
  while (!isFree(`${name} ${number}`)) number++;
  return `${name} ${number}`;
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
  return key === '' || key === ME_KEY ? FALLBACK_MEMBER_NAME : name;
}
