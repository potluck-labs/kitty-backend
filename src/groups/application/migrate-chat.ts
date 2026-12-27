import { Inject, Injectable } from '@nestjs/common';
import { NotificationsFrontDesk } from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { ChatNotLinked } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { withNewChatId } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

export interface MigrateChatRequest {
  /** The Channel that asks. The chat is one of its own. */
  channel: Channel;
  /** The id the chat had until now. */
  chatId: string;
  newChatId: string;
}

/**
 * Moves a Group's link to the new id that the Channel gave the chat, with every Notification that
 * still has to reach the chat. It tells no one.
 */
@Injectable()
export class MigrateChat {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly notifications: NotificationsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  /** Returns the Group that the chat is linked to. */
  execute({ channel, chatId, newChatId }: MigrateChatRequest): Promise<{ id: Id; name: string }> {
    return this.unitOfWork.allOrNothing(async () => {
      // Whoever writes a Notification to the chat holds the Group too. So none is written to the
      // old id after this.
      const group = await this.groups.lockByChat(channel, chatId);
      if (group === undefined) throw new ChatNotLinked();
      await this.groups.save(withNewChatId(group, channel, newChatId));
      await this.notifications.moveToNewChatId({ channel, oldChatId: chatId, newChatId });
      return { id: group.id, name: group.name };
    });
  }
}
