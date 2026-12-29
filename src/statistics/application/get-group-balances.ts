import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { NotFound } from '../../shared/refusals.js';
import { type BalanceLine, balanceLines } from './balance-lines.js';
import { DEBTS, type Debts } from './debts.js';

export interface GetGroupBalancesRequest {
  userId: Id;
  groupId: Id;
}

/** Reads who owes whom in a Group, for one of its current Members. Anyone else gets `NotFound`. */
@Injectable()
export class GetGroupBalances {
  constructor(
    private readonly groups: GroupsFrontDesk,
    @Inject(DEBTS) private readonly debts: Debts,
  ) {}

  async execute({ userId, groupId }: GetGroupBalancesRequest): Promise<BalanceLine[]> {
    const groups = await this.groups.currentGroupsOf(userId);
    const group = groups.find(({ id }) => id === groupId);
    if (group === undefined) throw new NotFound();
    return balanceLines(await this.debts.among(group.members), group.members);
  }
}
