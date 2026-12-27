import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { groupOfMember, inviteCodeOf } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

export interface GetInviteCodeRequest {
  userId: Id;
  groupId: Id;
}

/** Reads a Group's Invite code for one of its current Members. Anyone else gets `NotFound`. */
@Injectable()
export class GetInviteCode {
  constructor(@Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository) {}

  async execute({ userId, groupId }: GetInviteCodeRequest): Promise<string> {
    return inviteCodeOf(groupOfMember(await this.groups.findById(groupId), userId));
  }
}
