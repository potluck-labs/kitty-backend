import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { ChatNotLinked } from '../../shared/refusals.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

export interface GetChatRequest {
  /** The Channel that asks. The chat is one of its own. */
  channel: Channel;
  chatId: string;
}

/**
 * Reads which Group a chat is linked to. It doesn't ask who the User is, because the bot must also
 * answer one in the chat who isn't a Member.
 */
@Injectable()
export class GetChat {
  constructor(@Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository) {}

  async execute({ channel, chatId }: GetChatRequest): Promise<{ id: Id; name: string }> {
    const group = await this.groups.findByChat(channel, chatId);
    if (group === undefined) throw new ChatNotLinked();
    return { id: group.id, name: group.name };
  }
}
