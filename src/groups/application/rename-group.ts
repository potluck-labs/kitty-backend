import { Inject, Injectable } from '@nestjs/common';
import { NotificationsFrontDesk } from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { groupAndMember, withName } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type GroupView, groupView } from './group-view.js';
import { recipientsIn } from './recipients.js';

export interface RenameGroupRequest {
  /** The User who renames the Group, who can be any current Member. */
  userId: Id;
  /** The Channel the User renames through. It delivers the Notifications about it. */
  channel: Channel;
  groupId: Id;
  /** The new name as the User typed it. */
  name: string;
}

/** Gives a Group another name, and tells the other Members. */
@Injectable()
export class RenameGroup {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, channel, groupId, name }: RenameGroupRequest): Promise<GroupView> {
    return this.unitOfWork.allOrNothing(async () => {
      const { group, member } = groupAndMember(await this.groups.lockById(groupId), userId);
      const renamed = withName(group, name);
      // Exactly the same name, so there is nothing to change or to tell.
      if (renamed.name === group.name) return groupView(group, channel);
      await this.groups.save(renamed);
      await this.notifications.write({
        channel,
        recipients: await recipientsIn(renamed, { users: this.users, channel, actor: userId }),
        content: {
          type: 'group_renamed',
          data: {
            group: { id: renamed.id, name: renamed.name },
            old_name: group.name,
            new_name: renamed.name,
            renamed_by: { id: member.id, name: member.name },
          },
        },
      });
      return groupView(renamed, channel);
    });
  }
}
