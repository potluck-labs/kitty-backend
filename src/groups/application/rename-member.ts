import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { groupOfMember, withMemberName } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

export interface RenameMemberRequest {
  /** The User who renames the Member. */
  userId: Id;
  groupId: Id;
  memberId: Id;
  /** The name as the User typed it. */
  name: string;
}

/** Gives a Member another name in one Group. It tells no one. */
@Injectable()
export class RenameMember {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({
    userId,
    groupId,
    memberId,
    name,
  }: RenameMemberRequest): Promise<{ id: Id; name: string; isPlaceholder: boolean }> {
    return this.unitOfWork.allOrNothing(async () => {
      const found = groupOfMember(await this.groups.lockById(groupId), userId);
      const { group, member } = withMemberName(found, { userId, memberId, name });
      await this.groups.save(group);
      return { id: member.id, name: member.name, isPlaceholder: member.userId === null };
    });
  }
}
