import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { ChatAlreadyLinked, type ChatLink, groupNameFromTitle, newGroup } from '../domain/group.js';
import { newInviteCode } from '../domain/invite-code.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type GroupView, groupView } from './group-view.js';

export type CreateGroupRequest = {
  /** The maker, who becomes the Group owner. */
  userId: Id;
  /** The Channel that asks. A chat is one of its own. */
  channel: Channel;
} & (
  | {
      /** The Group's name as the User typed it. */
      name: string;
    }
  | {
      /** The chat to link. The Group is named after its title. */
      chat: { chatId: string; title: string };
    }
);

export interface CreatedGroup extends GroupView {
  /** Whether the chat's title gave no usable name, so the Group is called "Group chat". */
  nameFromFallback: boolean;
}

/**
 * Makes a Group with the User as its only Member, its default Categories, and the link to the chat
 * it is made from, all or nothing.
 */
@Injectable()
export class CreateGroup {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly users: UsersFrontDesk,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute(request: CreateGroupRequest): Promise<CreatedGroup> {
    const { userId, channel } = request;
    return this.unitOfWork.allOrNothing(async () => {
      // Before the count of their Groups, so two requests at once can't both pass the limit.
      await this.users.lockUser(userId);
      const { name, isFallback, chatLink } =
        'chat' in request
          ? await this.fromChat({ channel, ...request.chat })
          : { name: request.name, isFallback: false, chatLink: null };
      const group = newGroup({
        ids: { group: this.newId(), member: this.newId() },
        inviteCode: newInviteCode(this.random),
        name,
        chatLink,
        userId,
        currentGroups: await this.groups.listForUser(userId),
      });
      // The Group comes first, because its Categories name it.
      await this.groups.add(group);
      await this.ledger.createDefaultCategories(group.id);
      return { ...groupView(group, channel), nameFromFallback: isFallback };
    });
  }

  /** The name a chat gives its Group, and the link. Refuses a chat that has a link already. */
  private async fromChat(chatLink: ChatLink) {
    const { name, isFallback } = groupNameFromTitle(chatLink.title);
    const linked = await this.groups.findByChat(chatLink.channel, chatLink.chatId);
    if (linked !== undefined) throw new ChatAlreadyLinked();
    return { name, isFallback, chatLink };
  }

  private newId(): Id {
    return newId(this.clock, this.random);
  }
}
