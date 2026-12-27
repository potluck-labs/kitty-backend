import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { Group } from '../domain/group.js';

/** Saves and loads Groups whole, with their current Members and their chat links (ADR 0007). */
export interface GroupRepository {
  /**
   * Saves a new Group with its Members and its chat. Throws `ChatAlreadyLinked` when the chat has
   * a link already, also one that another request saved in the meantime.
   */
  add(group: Group): Promise<void>;
  /**
   * Saves a Group that one of the `lockBy` methods loaded in this unit of work. Its name, new
   * Members, the names of its Members, new chats, chats it no longer has, and the ids of its chats
   * are all that can have changed, until a use case changes something else. Throws
   * `ChatAlreadyLinked` for a new chat, as `add` does. When a chat's new id has a link already, that
   * is no refusal but a plain error, because the Channel never gives two chats one id.
   */
  save(group: Group): Promise<void>;
  /** The Group with this id, or undefined when there is none or it has ended. */
  findById(id: Id): Promise<Group | undefined>;
  /**
   * The same as `findById`, but the Group is held until this unit of work ends (local ADR 0012).
   * A use case that also locks a User does that first.
   */
  lockById(id: Id): Promise<Group | undefined>;
  /**
   * The Group with this Invite code, held until this unit of work ends (local ADR 0012), or
   * undefined when no Group that is still active has it. A use case that also locks a User does
   * that first.
   */
  lockByInviteCode(code: string): Promise<Group | undefined>;
  /**
   * The Group that this Link code was issued for, held until this unit of work ends (local ADR
   * 0012), or undefined when no Group that is still active has it. A cancelled, used, or expired
   * code finds its Group too, so read the code after this. A use case that also locks a User does
   * that first.
   */
  lockByLinkCode(code: string): Promise<Group | undefined>;
  /**
   * The same as `findByChat`, but the Group is held until this unit of work ends (local ADR 0012).
   * It is undefined, too, when the chat got another id or was unlinked before the Group was held. A
   * use case that also locks a User does that first.
   */
  lockByChat(channel: Channel, chatId: string): Promise<Group | undefined>;
  /** The Group linked to this chat in this Channel, or undefined when none is that is active. */
  findByChat(channel: Channel, chatId: string): Promise<Group | undefined>;
  /**
   * Every Group that hasn't ended and where the User is a current Member, the oldest first.
   */
  listForUser(userId: Id): Promise<Group[]>;
}

export const GROUP_REPOSITORY = Symbol('GroupRepository');
