import { Inject, Injectable } from '@nestjs/common';
import {
  NotificationsFrontDesk,
  type Recipient,
} from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { InviteCodeUnknown } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { type Group, sharesNameWithOneOf, withNewMember } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

export interface JoinGroupRequest {
  /** The sender, who becomes a Member. */
  userId: Id;
  /** The Channel the sender joins through. It delivers the Notifications about it. */
  channel: Channel;
  inviteCode: string;
  /** The sender's first name in the Channel. */
  firstName: string;
  /** The first letter of the sender's last name, or `null` when they have none. */
  lastInitial: string | null;
}

/** The Group the sender joined, and the Member they are in it. */
export interface Membership {
  group: { id: Id; name: string };
  member: { id: Id; name: string };
  /** `same_group_name` when another current Group of the sender has a name that matches. */
  warnings: 'same_group_name'[];
}

/** Makes the User a Member of the Group that has the Invite code, and tells the other Members. */
@Injectable()
export class JoinGroup {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute(request: JoinGroupRequest): Promise<Membership> {
    const { userId, channel, inviteCode, firstName, lastInitial } = request;
    return this.unitOfWork.allOrNothing(async () => {
      // The User before the Group, in every use case that locks both (local ADR 0012).
      await this.users.lockUser(userId);
      const found = await this.groups.lockByInviteCode(inviteCode);
      if (found === undefined) throw new InviteCodeUnknown();
      const currentGroups = await this.groups.listForUser(userId);
      const { group, member } = withNewMember(found, {
        id: newId(this.clock, this.random),
        userId,
        firstName,
        lastInitial,
        currentGroups,
      });
      await this.groups.save(group);
      const joined = {
        group: { id: group.id, name: group.name },
        member: { id: member.id, name: member.name },
      };
      await this.notifications.write({
        channel,
        recipients: await this.recipientsIn(group, { channel, actor: userId }),
        content: { type: 'member_joined', data: joined },
      });
      return {
        ...joined,
        // The User wasn't in the Group yet, so all of these are other Groups.
        warnings: sharesNameWithOneOf(group, currentGroups) ? ['same_group_name'] : [],
      };
    });
  }

  /** Each current User Member except the actor. One with no identity in the Channel is left out. */
  private async recipientsIn(
    group: Group,
    { channel, actor }: { channel: Channel; actor: Id },
  ): Promise<Recipient[]> {
    const userIds = group.members.map(({ userId }) => userId).filter((userId) => userId !== actor);
    const externalIds = await this.users.channelUserIdsOf(userIds, channel);
    return userIds.flatMap((userId) => {
      const externalId = externalIds.get(userId);
      return externalId === undefined ? [] : [{ kind: 'user', userId, externalId }];
    });
  }
}
