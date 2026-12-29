import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';

/**
 * The User who records a Transaction, as the users module's front desk describes them. A domain
 * file can't import that front desk (ADR 0007), so this says what the rules here need of it.
 */
export interface Sender {
  /** An IANA time zone name. */
  readonly timeZone: string;
  /** `null` until they add an Account. It is never closed or Untracked money. */
  readonly defaultAccountId: Id | null;
  /** Open and Closed. A deleted one is not in here. */
  readonly accounts: readonly OwnAccount[];
}

/** A User's own Account, which they use as the sender or see on a Transaction. Nobody else sees it. */
export interface OwnAccount {
  readonly id: Id;
  readonly name: string;
  readonly isUntracked: boolean;
  readonly isClosed: boolean;
  /** When it opened, or `null` for Untracked money, which has no opening. */
  readonly openedAt: Date | null;
}

/**
 * A Group where the User is a current Member, as the groups module's front desk describes it. The
 * User is the sender, or anyone else who reads a Transaction.
 */
export interface SeenGroup {
  readonly id: Id;
  readonly name: string;
  /** The current ones. */
  readonly members: readonly GroupMember[];
  /** The chats linked to it, at most one in each Channel. */
  readonly chats: readonly GroupChat[];
}

export interface GroupChat {
  readonly channel: Channel;
  /** The Channel's own id for the chat. */
  readonly chatId: string;
}

export type GroupMember = UserMember | PlaceholderMember;

interface NamedMember {
  readonly id: Id;
  readonly name: string;
}

export interface UserMember extends NamedMember {
  readonly userId: Id;
}

/** A Member with no User behind it (ADR 0011). */
export interface PlaceholderMember extends NamedMember {
  readonly userId: null;
  /** Its own Untracked money (ADR 0012). */
  readonly untrackedMoneyId: Id;
}

/** The current Member with this id, whom a rule has already found in the Group. */
export function memberOf({ members }: SeenGroup, memberId: Id): GroupMember {
  const member = members.find(({ id }) => id === memberId);
  if (member === undefined) throw new Error('The Group has no such Member.');
  return member;
}

/**
 * Whether the Group's linked chat in this Channel is the one with this id. No chat is, when the id
 * is undefined because the Channel named none.
 */
export function isLinkedChat(
  { chats }: SeenGroup,
  { channel, chatId }: { channel: Channel; chatId: string | undefined },
): boolean {
  // A string, because the lint rule sees that the only Channel always equals itself.
  const wanted: string = channel;
  return chats.some((chat) => chat.channel === wanted && chat.chatId === chatId);
}
