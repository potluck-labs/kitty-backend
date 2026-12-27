import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { groupOfMember } from '../domain/group.js';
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
    return groupView(groupOfMember(await this.groups.findById(groupId), userId));
  }
}
