import { Inject, Injectable } from '@nestjs/common';
import { NotificationsFrontDesk } from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { ChatNotLinked } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { memberWhoLinksOrUnlinks, withoutChatLink } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { recipientsIn } from './recipients.js';

export interface UnlinkChatRequest {
  /**
   * The User who unlinks the chat, who must be a current Member of its Group. `null` when the
   * Channel reports that someone removed the bot from the chat, which needs no permission.
   */
  userId: Id | null;
  /** The Channel that asks. The chat is one of its own. */
  channel: Channel;
  chatId: string;
}

/** Removes the link between a chat and its Group, and tells the Group. The Group stays. */
@Injectable()
export class UnlinkChat {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, channel, chatId }: UnlinkChatRequest): Promise<void> {
    return this.unitOfWork.allOrNothing(async () => {
      const found = await this.groups.lockByChat(channel, chatId);
      if (found === undefined) throw new ChatNotLinked();
      const member = userId === null ? null : memberWhoLinksOrUnlinks(found, userId);
      const { group, link } = withoutChatLink(found, channel);
      await this.groups.save(group);
      // The bot can still write to the chat when a Member unlinks it, but not once it was removed.
      // Without the link, the Notification goes to the Members.
      const told = member === null ? group : found;
      await this.notifications.write({
        channel,
        recipients: await recipientsIn(told, { users: this.users, channel, actor: userId }),
        content: {
          type: 'chat_unlinked',
          data: {
            group: { id: group.id, name: group.name },
            chat_title: link.title,
            unlinked_by: member && { id: member.id, name: member.name },
            reason: null,
          },
        },
      });
    });
  }
}
