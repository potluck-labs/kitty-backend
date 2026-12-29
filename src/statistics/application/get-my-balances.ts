import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { type BalanceLine, balanceLines } from './balance-lines.js';
import { type Debt, DEBTS, type Debts, type OwnBalance } from './debts.js';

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
    @Inject(DEBTS) private readonly debts: Debts,
  ) {}

  async execute({ userId }: { userId: Id }): Promise<MyBalanceLine[]> {
    const groups = await this.groups.currentGroupsOf(userId);
    // One query for the Members of every Group, not one for each Group.
    const balances = await this.debts.ofUser(
      userId,
      groups.flatMap(({ members }) => members.map(({ id }) => id)),
    );
    return groups.flatMap(({ id, name, members }) => {
      const me = members.find((member) => member.userId === userId);
      if (me === undefined) return [];
      const debts = balances
        .filter(({ otherMemberId }) => members.some((member) => member.id === otherMemberId))
        .map((balance) => debtOf(me.id, balance));
      return balanceLines(debts, members).map((line) => ({ ...line, group: { id, name } }));
    });
  }
}

/** Who owes whom, from the User's side of a balance. */
function debtOf(myMemberId: Id, { kind, otherMemberId, amount }: OwnBalance): Debt {
  return amount > 0
    ? { kind, debtorId: otherMemberId, creditorId: myMemberId, amount }
    : { kind, debtorId: myMemberId, creditorId: otherMemberId, amount: -amount };
}
