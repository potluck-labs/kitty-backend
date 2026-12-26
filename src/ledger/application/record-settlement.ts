import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { NotBuilt } from '../../shared/not-built.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { checkSettlement, type SettlementFields } from '../domain/loan-and-settlement.js';

export interface RecordSettlementRequest extends SettlementFields {
  readonly userId: Id;
}

/**
 * Refuses a Settlement that breaks a rule. One that breaks none is `NotBuilt`, because its Postings
 * come in milestone 4. No Group has two Members before milestone 3, so until then no request gets
 * there.
 */
@Injectable()
export class RecordSettlement {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ userId, ...fields }: RecordSettlementRequest): Promise<never> {
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const groups = await this.groups.currentGroupsOf(userId);
      checkSettlement(fields, sender, { userId, groups }, this.clock.now());
      throw new NotBuilt();
    });
  }
}
