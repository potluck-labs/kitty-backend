import type { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { NotFound, NotPermitted } from '../../shared/refusals.js';
import {
  checkIsCurrent,
  mayChange,
  mayReadWithNoGroup,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import type { GroupMember, SeenGroup } from '../domain/sender.js';
import { ownGroup } from '../domain/transaction.js';
import type { TransactionRepository } from './transaction-repository.js';

/** A change that a User sends to a Transaction, for the revision they saw. */
export interface ChangeRequest {
  readonly userId: Id;
  readonly transactionId: Id;
  /** The number of that revision, from `If-Match`. */
  readonly revision: number;
}

/** A Transaction that this unit of work holds, and what the User has in its Group. */
export interface LockedTransaction {
  readonly transaction: RecordedTransaction;
  /** Its Group and the User's own Member in it, or `null` when it has no Group. */
  readonly inGroup: { readonly group: SeenGroup; readonly ownMember: GroupMember } | null;
  /** Every Group where the User is a current Member. Empty for a Transaction with no Group. */
  readonly groups: readonly SeenGroup[];
}

/**
 * Holds a Transaction until the unit of work ends, and checks that this User may change it now.
 * Call it once the sender's User is locked (local ADR 0008), and before any check on what they
 * sent. It throws the same named errors for every kind and every change, in this order:
 *
 * 1. `NotFound` when they may not read it.
 * 2. `NotPermitted` when they may read it but not change it.
 * 3. `TransactionDeleted` when it is deleted, whatever revision they saw.
 * 4. `RevisionConflict` when they saw another revision than the current one.
 */
export async function lockForChange(
  transactions: TransactionRepository,
  groupsFrontDesk: GroupsFrontDesk,
  { userId, transactionId, revision }: ChangeRequest,
): Promise<LockedTransaction> {
  const transaction = await transactions.lockById(transactionId);
  if (transaction === undefined) throw new NotFound();
  const { groupId } = transaction;
  const groups = groupId === null ? [] : await groupsFrontDesk.currentGroupsOf(userId);
  const inGroup = groupId === null ? null : ownGroup({ userId, groups }, groupId);
  if (inGroup === null && !mayReadWithNoGroup(transaction, userId)) throw new NotFound();
  const ownMemberId = inGroup?.ownMember.id ?? null;
  if (!mayChange(transaction, { userId, ownMemberId })) throw new NotPermitted();
  checkIsCurrent(transaction, revision);
  return { transaction, inGroup, groups };
}
