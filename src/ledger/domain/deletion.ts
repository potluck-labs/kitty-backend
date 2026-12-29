import type { Id } from '../../shared/ids.js';
import { cancellingPostings } from './edit.js';
import type { RecordedTransaction } from './recorded-transaction.js';
import type { Revision } from './transaction.js';

/**
 * The revision that a delete adds to a Transaction of any kind. It holds only Postings that cancel
 * the last revision, corrections included, so every balance goes back (ADR 0004). It keeps who
 * deleted the Transaction and when. No Channel ever sees it (local ADR 0015).
 *
 * @param by The Member who deletes it, or `null` when the Transaction has no Group.
 */
export function deletionOf(
  { revision: last }: RecordedTransaction,
  { by, now }: { by: Id | null; now: Date },
  newId: () => Id,
): Revision {
  return {
    ...last,
    number: last.number + 1,
    authorMemberId: by,
    recordedAt: now,
    postings: cancellingPostings(last, newId),
  };
}
