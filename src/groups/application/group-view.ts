import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { Group } from '../domain/group.js';

/** A Group with its current Members, as a use case of this module returns it. */
export interface GroupView {
  id: Id;
  name: string;
  isPersonal: boolean;
  /** The Group owner's Member. */
  ownerMemberId: Id;
  members: { id: Id; name: string; isPlaceholder: boolean }[];
  /** The chat linked in the Channel that asks, or `null` when there is none. */
  chat: { chatId: string; title: string } | null;
}

/** @param channel The Channel that asks. A chat in another Channel isn't shown. */
export function groupView(group: Group, channel: Channel): GroupView {
  const owner = group.members.find((member) => member.userId === group.ownerUserId);
  // The Group owner is always a current Member, so this is a bug in the backend.
  if (owner === undefined) throw new Error('The Group owner is not a current Member.');
  // A string, because the lint rule sees that the only Channel always equals itself.
  const asking: string = channel;
  const chat = group.chatLinks.find((link) => link.channel === asking);
  return {
    id: group.id,
    name: group.name,
    isPersonal: group.personalUserId !== null,
    ownerMemberId: owner.id,
    // Every Member is a User until Groups can have Placeholder Members.
    members: group.members.map(({ id, name }) => ({ id, name, isPlaceholder: false })),
    chat: chat === undefined ? null : { chatId: chat.chatId, title: chat.title },
  };
}
