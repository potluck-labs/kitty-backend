import { Inject, Injectable } from '@nestjs/common';
import { NotificationsFrontDesk } from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { LinkCodeUnknown, NotPermitted } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { ChatAlreadyLinked, withChatLink } from '../domain/group.js';
import { usedLinkCode } from '../domain/link-code.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { LINK_CODE_REPOSITORY, type LinkCodeRepository } from './link-code-repository.js';
import { recipientsIn } from './recipients.js';

export interface LinkChatRequest {
  /** The User who links the chat, who must be a current Member of the code's Group. */
  userId: Id;
  /** The Channel that asks. The chat is one of its own. */
  channel: Channel;
  linkCode: string;
  chatId: string;
  /** The chat's title, which is kept whole. */
  title: string;
}

/** Links a chat to the Group that has the Link code, uses the code up, and tells the Group. */
@Injectable()
export class LinkChat {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    @Inject(LINK_CODE_REPOSITORY) private readonly linkCodes: LinkCodeRepository,
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Returns the Group that the chat is now linked to. */
  execute(request: LinkChatRequest): Promise<{ id: Id; name: string }> {
    const { userId, channel, chatId, title } = request;
    return this.unitOfWork.allOrNothing(async () => {
      const linkCode = await this.linkCodes.lock(request.linkCode);
      if (linkCode === undefined) throw new LinkCodeUnknown();
      const found = await this.groups.lockById(linkCode.groupId);
      // The Group has ended.
      if (found === undefined) throw new LinkCodeUnknown();
      const used = usedLinkCode(linkCode, this.clock.now());
      const member = found.members.find((candidate) => candidate.userId === userId);
      if (member === undefined) throw new NotPermitted();
      // The chat's link comes before the Group's own, as the contract orders the refusals.
      const linked = await this.groups.findByChat(channel, chatId);
      if (linked !== undefined) throw new ChatAlreadyLinked();
      const group = withChatLink(found, { channel, chatId, title });
      await this.groups.save(group);
      await this.linkCodes.save(used);
      const groupRef = { id: group.id, name: group.name };
      await this.notifications.write({
        channel,
        recipients: await recipientsIn(group, { users: this.users, channel, actor: userId }),
        content: {
          type: 'chat_linked',
          data: {
            group: groupRef,
            chat_title: title,
            linked_by: { id: member.id, name: member.name },
          },
        },
      });
      return groupRef;
    });
  }
}
