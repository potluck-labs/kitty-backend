import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { RecordLoanOrSettlement } from '../../src/ledger/application/record-loan-or-settlement.js';
import type { BalanceKind } from '../../src/ledger/domain/book.js';
import type { Id } from '../../src/shared/ids.js';
import type { Backend } from './backend.js';

/**
 * Records that one Member handed money to another, who owes it back from then on: a Settlement of
 * this balance, by whichever of the two is a User.
 *
 * @param get The provider the backend uses for a class or token.
 * @param owed The two Members by their ids, and the balance that the amount counts toward.
 */
export async function recordMemberBalance(
  get: Backend['get'],
  {
    groupId,
    balance,
    owedTo,
    owedBy,
    amount,
  }: { groupId: Id; balance: BalanceKind; owedTo: Id; owedBy: Id; amount: number },
): Promise<void> {
  const group = await get<GroupRepository>(GROUP_REPOSITORY).findById(groupId);
  const sides = group?.members.filter(({ id }) => id === owedTo || id === owedBy) ?? [];
  const userId = sides.find((member) => member.userId !== null)?.userId;
  if (userId == null) throw new Error('Neither of the two is a Member with a User.');
  await get(RecordLoanOrSettlement).execute({
    kind: 'settlement',
    userId,
    amount,
    groupId,
    payerMemberId: owedTo,
    payeeMemberId: owedBy,
    balance,
    accountId: undefined,
    note: null,
    happenedAt: undefined,
    channel: 'telegram',
    originChatId: undefined,
  });
}
