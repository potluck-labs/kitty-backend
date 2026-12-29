import type { Id } from '../../shared/ids.js';

/** One signed amount in cents on one Ledger account. */
export interface Posting {
  readonly id: Id;
  readonly ledgerAccountId: Id;
  readonly amount: number;
}

/** A Posting on a revision of a Transaction. */
export interface TransactionPosting extends Posting {
  /**
   * Whether it is half of a correction (ADR 0012). The others alone say what the Transaction moved,
   * and between which Ledger accounts (local ADR 0011). A sum counts both.
   */
  readonly isCorrection: boolean;
  /**
   * Whether it cancels a Posting of the revision before. The others are the ones in force from this
   * revision on, and alone say what the Transaction is (local ADR 0014). A sum counts both.
   */
  readonly isCancelling: boolean;
}

/** A Ledger account that an amount goes to or comes from. */
export interface LedgerSide {
  readonly ledgerAccountId: Id;
  /**
   * When its Account opened, or `null` when it has no opening: Untracked money, and a Ledger
   * account that isn't an Account's, such as a Category total.
   */
  readonly openedAt: Date | null;
}

/**
 * This amount on one Ledger account, and its opposite on another, so the two sum to zero.
 * `newId` gives each its id.
 */
export function bothSides(
  { to, from, amount }: { to: Id; from: Id; amount: number },
  newId: () => Id,
): Posting[] {
  return [
    { id: newId(), ledgerAccountId: to, amount },
    // Subtracted from 0, because negating 0 gives JavaScript's `-0`.
    { id: newId(), ledgerAccountId: from, amount: 0 - amount },
  ];
}
