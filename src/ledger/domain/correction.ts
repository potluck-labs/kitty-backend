import type { Id } from '../../shared/ids.js';
import { bothSides, type LedgerSide, type TransactionPosting } from './posting.js';

/**
 * The correction of this amount, which a revision puts on one side: the same amount back, against
 * the User's Correction Ledger account. So an Account keeps the balance it was opened with, which
 * already counts what happened before (ADR 0012).
 *
 * There is none when the revision happened at the opening or after it, or when the side has no
 * opening. Call it for each amount a revision puts on an Account. `newId` gives each Posting its
 * id.
 */
export function correctionPostings(
  { ledgerAccountId, openedAt }: LedgerSide,
  amount: number,
  { happenedAt, correctionLedgerAccountId }: { happenedAt: Date; correctionLedgerAccountId: Id },
  newId: () => Id,
): TransactionPosting[] {
  if (openedAt === null || happenedAt.getTime() >= openedAt.getTime()) return [];
  return bothSides(
    { to: ledgerAccountId, from: correctionLedgerAccountId, amount: 0 - amount },
    newId,
  ).map((posting) => ({ ...posting, isCorrection: true, isCancelling: false }));
}
