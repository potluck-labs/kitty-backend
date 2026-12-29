import type { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import {
  NotFound,
  NotPermitted,
  RevisionConflict,
  TransactionDeleted,
} from '../../shared/refusals.js';
import {
  mayChange,
  mayReadWithNoGroup,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import { ownGroup } from '../domain/transaction.js';
import type { TransactionRepository } from './transaction-repository.js';

/** A change that a User sends to a Transaction, for the revision they saw. */
export interface ChangeRequest {
  readonly userId: Id;
  readonly transactionId: Id;
  /** The number of that revision, from `If-Match`. */
  readonly revision: number;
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
  groups: GroupsFrontDesk,
  { userId, transactionId, revision }: ChangeRequest,
): Promise<RecordedTransaction> {
  const transaction = await transactions.lockById(transactionId);
  if (transaction === undefined) throw new NotFound();
  const ownMemberId = await ownMemberIdOn(transaction, userId, groups);
  if (!mayChange(transaction, { userId, ownMemberId })) throw new NotPermitted();
  if (transaction.deletedAt !== null) throw new TransactionDeleted();
  const { number } = transaction.revision;
  if (revision !== number) throw new RevisionConflict(number);
  return transaction;
}

/**
 * The User's Member in the Transaction's Group, or `null` when it has no Group. Throws `NotFound`
 * for a User who may not read it.
 */
async function ownMemberIdOn(
  transaction: RecordedTransaction,
  userId: Id,
  groups: GroupsFrontDesk,
): Promise<Id | null> {
  if (transaction.groupId === null) {
    if (!mayReadWithNoGroup(transaction, userId)) throw new NotFound();
    return null;
  }
  const seen = { userId, groups: await groups.currentGroupsOf(userId) };
  return ownGroup(seen, transaction.groupId).ownMember.id;
}
