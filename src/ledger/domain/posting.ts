import type { Id } from '../../shared/ids.js';

/** One signed amount in cents on one Ledger account. */
export interface Posting {
  readonly id: Id;
  readonly ledgerAccountId: Id;
  readonly amount: number;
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
