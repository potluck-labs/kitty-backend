import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { groupOfMember, withPlaceholderMember } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type MemberView, memberView } from './group-view.js';

export interface AddPlaceholderMemberRequest {
  /** The User who adds them, who can be any current Member. */
  userId: Id;
  groupId: Id;
  /** The name as the User typed it. */
  name: string;
}

/** Adds a Member with no User behind it to a Group (ADR 0011). It tells no one. */
@Injectable()
export class AddPlaceholderMember {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    private readonly users: UsersFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, groupId, name }: AddPlaceholderMemberRequest): Promise<MemberView> {
    return this.unitOfWork.allOrNothing(async () => {
      const found = groupOfMember(await this.groups.lockById(groupId), userId);
      const { group, member } = withPlaceholderMember(found, {
        id: newId(this.clock, this.random),
        untrackedMoneyId: newId(this.clock, this.random),
        name,
      });
      await this.groups.save(group);
      await this.users.addPlaceholderUntrackedMoney({
        memberId: member.id,
        accountId: member.untrackedMoneyId,
      });
      return memberView(member);
    });
  }
}
