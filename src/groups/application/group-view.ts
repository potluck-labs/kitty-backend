import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { chatLinkIn, type Group, type Member } from '../domain/group.js';

/** A Member, as a use case of this module returns it. */
export interface MemberView {
  id: Id;
  name: string;
  isPlaceholder: boolean;
}

export function memberView({ id, userId, name }: Member): MemberView {
  return { id, name, isPlaceholder: userId === null };
}

/** A Group with its current Members, as a use case of this module returns it. */
export interface GroupView {
  id: Id;
  name: string;
  isPersonal: boolean;
  /** The Group owner's Member. */
  ownerMemberId: Id;
  members: MemberView[];
  /** The chat linked in the Channel that asks, or `null` when there is none. */
  chat: { chatId: string; title: string } | null;
}

/** @param channel The Channel that asks. A chat in another Channel isn't shown. */
export function groupView(group: Group, channel: Channel): GroupView {
  const owner = group.members.find((member) => member.userId === group.ownerUserId);
  // The Group owner is always a current Member, so this is a bug in the backend.
  if (owner === undefined) throw new Error('The Group owner is not a current Member.');
  const chat = chatLinkIn(group, channel);
  return {
    id: group.id,
    name: group.name,
    isPersonal: group.personalUserId !== null,
    ownerMemberId: owner.id,
    members: group.members.map(memberView),
    chat: chat === undefined ? null : { chatId: chat.chatId, title: chat.title },
  };
}
