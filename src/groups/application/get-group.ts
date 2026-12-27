import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { groupOfMember } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type GroupView, groupView } from './group-view.js';

export interface GetGroupRequest {
  userId: Id;
  groupId: Id;
  /** The Channel that asks. The Group's chat is the one linked in it. */
  channel: Channel;
}

/** Reads a Group for one of its current Members. Anyone else gets `NotFound`. */
@Injectable()
export class GetGroup {
  constructor(@Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository) {}

  async execute({ userId, groupId, channel }: GetGroupRequest): Promise<GroupView> {
    return groupView(groupOfMember(await this.groups.findById(groupId), userId), channel);
  }
}
