import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { newGroup } from '../domain/group.js';
import { newInviteCode } from '../domain/invite-code.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { type GroupView, groupView } from './group-view.js';

export interface CreateGroupRequest {
  /** The maker, who becomes the Group owner. */
  userId: Id;
  /** The Group's name as the User typed it. */
  name: string;
}

/** Makes a Group with the User as its only Member, and its default Categories, all or nothing. */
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

  execute({ userId, name }: CreateGroupRequest): Promise<GroupView> {
    return this.unitOfWork.allOrNothing(async () => {
      // Before the count of their Groups, so two requests at once can't both pass the limit.
      await this.users.lockUser(userId);
      const group = newGroup({
        ids: { group: this.newId(), member: this.newId() },
        inviteCode: newInviteCode(this.random),
        name,
        userId,
        currentGroups: await this.groups.listForUser(userId),
      });
      // The Group comes first, because its Categories name it.
      await this.groups.add(group);
      await this.ledger.createDefaultCategories(group.id);
      return groupView(group);
    });
  }

  private newId(): Id {
    return newId(this.clock, this.random);
  }
}
