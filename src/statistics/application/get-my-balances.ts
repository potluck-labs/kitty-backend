import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { type BalanceLine, balanceLines } from './balance-lines.js';
import {
  MEMBER_BALANCES,
  type MemberBalance,
  type MemberBalances,
  type OwnBalance,
} from './member-balances.js';

/** What the User owes one Member of a Group, or that Member owes them. */
export interface MyBalanceLine extends BalanceLine {
  readonly group: { readonly id: Id; readonly name: string };
}

/**
 * Reads a User's own balances in every Group where they are a current Member. The lines come by
 * Group, the oldest first, and within a Group in the order of `balanceLines`.
 */
@Injectable()
export class GetMyBalances {
  constructor(
    private readonly groups: GroupsFrontDesk,
    @Inject(MEMBER_BALANCES) private readonly balances: MemberBalances,
  ) {}

  async execute({ userId }: { userId: Id }): Promise<MyBalanceLine[]> {
    const groups = await this.groups.currentGroupsOf(userId);
    // One query for the Members of every Group, not one for each Group.
    const ownBalances = await this.balances.ofUser(
      userId,
      groups.flatMap(({ members }) => members.map(({ id }) => id)),
    );
    return groups.flatMap(({ id, name, members }) => {
      const me = members.find((member) => member.userId === userId);
      if (me === undefined) return [];
      const balances = ownBalances
        .filter(({ otherMemberId }) => members.some((member) => member.id === otherMemberId))
        .map((balance) => memberBalanceOf(me.id, balance));
      return balanceLines(balances, members).map((line) => ({ ...line, group: { id, name } }));
    });
  }
}

/** Who owes whom, from the User's side of a balance. */
function memberBalanceOf(
  myMemberId: Id,
  { kind, otherMemberId, amount }: OwnBalance,
): MemberBalance {
  return amount > 0
    ? { kind, debtorId: otherMemberId, creditorId: myMemberId, amount }
    : { kind, debtorId: myMemberId, creditorId: otherMemberId, amount: -amount };
}
