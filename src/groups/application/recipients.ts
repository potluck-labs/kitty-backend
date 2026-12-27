import type { Recipient } from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { UsersFrontDesk } from '../../users/application/front-desk.js';
import { chatLinkIn, type Group } from '../domain/group.js';

/**
 * Whom a Notification to the Group goes to. When the Group has a chat in the Channel, that is the
 * chat and no Member. Otherwise it is each current User Member except the actor, without those who
 * have no identity in the Channel. A Placeholder Member never gets one. The actor is `null` when no
 * User is behind the change, and then no User Member is left out.
 */
export async function recipientsIn(
  group: Group,
  { users, channel, actor }: { users: UsersFrontDesk; channel: Channel; actor: Id | null },
): Promise<Recipient[]> {
  const chat = chatLinkIn(group, channel);
  if (chat !== undefined) {
    return [{ kind: 'group', groupId: group.id, externalChatId: chat.chatId }];
  }
  const userIds = group.members
    .map(({ userId }) => userId)
    .filter((userId) => userId !== null)
    .filter((userId) => userId !== actor);
  const externalIds = await users.channelUserIdsOf(userIds, channel);
  return userIds.flatMap((userId) => {
    const externalId = externalIds.get(userId);
    return externalId === undefined ? [] : [{ kind: 'user', userId, externalId }];
  });
}
