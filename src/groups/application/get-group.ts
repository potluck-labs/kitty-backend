import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { NotFound } from '../../shared/refusals.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type GroupView, groupView } from './group-view.js';

export interface GetGroupRequest {
  userId: Id;
  groupId: Id;
}

/** Reads a Group for one of its current Members. Anyone else gets `NotFound`. */
@Injectable()
export class GetGroup {
  constructor(@Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository) {}

  async execute({ userId, groupId }: GetGroupRequest): Promise<GroupView> {
    const group = await this.groups.findById(groupId);
    if (group === undefined || !group.members.some((member) => member.userId === userId)) {
      throw new NotFound();
    }
    return groupView(group);
  }
}
