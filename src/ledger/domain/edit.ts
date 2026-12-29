import type { Id } from '../../shared/ids.js';
import { ValidationFailed } from '../../shared/refusals.js';
import { transactionDate } from '../../shared/transaction-date.js';
import type { PlacedPosting } from './planned-posting.js';
import type { TransactionPosting } from './posting.js';
import type { RecordedTransaction } from './recorded-transaction.js';
import {
  newPostings,
  type RecordingTime,
  type Revision,
  type TransactionFields,
} from './transaction.js';

/**
 * Refuses an edit into another kind. Check it before the other fields, because those belong to the
 * kind that was sent.
 */
export function checkKindStays({ kind }: RecordedTransaction, sent: string): void {
  if (sent !== kind) throw new ValidationFailed([{ field: 'kind', code: 'kind_changed' }]);
}

/**
 * Refuses an edit that names another Group. Check it right after the kind and before anything else is
 * looked up, so the answer never says whether the sender could see that Group.
 */
export function checkGroupStays({ groupId }: RecordedTransaction, sent: Id): void {
  if (sent !== groupId) {
    throw new ValidationFailed([{ field: 'group_id', code: 'group_changed' }]);
  }
}

/** Who writes a revision, and what only an Expense says on it. */
type RevisionFacts = Pick<Revision, 'authorMemberId' | 'categoryId' | 'merchant' | 'split'>;

/**
 * The revision that an edit adds to a Transaction of any kind: Postings that cancel the current
 * revision, then these new ones with the corrections they need (ADR 0004). The check of its kind
 * has passed on the fields.
 *
 * Without `happenedAt`, the moment and the Transaction date both stay. With it, the date is computed
 * again, in the time zone of the User who sends the edit (ADR 0014).
 */
export function nextRevision(
  { revision: current }: RecordedTransaction,
  facts: RevisionFacts,
  { note, happenedAt }: TransactionFields,
  { postings, timeZone, now }: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Revision {
  const date =
    happenedAt === undefined
      ? { happenedAt: current.happenedAt, happenedOn: current.happenedOn }
      : { happenedAt, happenedOn: transactionDate(happenedAt, timeZone) };
  return {
    ...facts,
    ...date,
    number: current.number + 1,
    recordedAt: now,
    note,
    postings: [
      ...cancellingPostings(current, newId),
      ...newPostings(postings, date.happenedAt, newId),
    ],
  };
}

/**
 * The Postings that cancel this revision: the opposite of each one in force, its corrections
 * included. One that cancels a correction is still part of a correction.
 */
export function cancellingPostings(
  { postings }: RecordedTransaction['revision'],
  newId: () => Id,
): TransactionPosting[] {
  return postings.map(({ ledgerAccountId, amount, isCorrection }) => ({
    id: newId(),
    ledgerAccountId,
    // Subtracted from 0, as in `bothSides`.
    amount: 0 - amount,
    isCorrection,
    isCancelling: true,
  }));
}
