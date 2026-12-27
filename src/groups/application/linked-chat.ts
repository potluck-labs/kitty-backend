import { ChatAlreadyLinked, type ChatLink } from '../domain/group.js';
import type { GroupRepository } from './group-repository.js';

/** Throws `ChatAlreadyLinked` when the chat has a link to a Group that is active. */
export async function refuseLinkedChat(
  groups: GroupRepository,
  { channel, chatId }: Pick<ChatLink, 'channel' | 'chatId'>,
): Promise<void> {
  const linked = await groups.findByChat(channel, chatId);
  if (linked !== undefined) throw new ChatAlreadyLinked();
}
