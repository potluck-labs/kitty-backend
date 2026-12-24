import type { Id } from '../../shared/ids.js';

/** A User's Book, with the Ledger accounts every Book has from the start (local ADR 0006). */
export interface Book {
  readonly id: Id;
  readonly userId: Id;
  /** The Ledger account on the other side of every opening balance. */
  readonly openingBalanceId: Id;
  /** The Ledger account that Income comes from. */
  readonly incomeId: Id;
  /** The Ledger account on the other side of every correction (ADR 0012). */
  readonly correctionId: Id;
}

/** A new Book for a User. `newId` gives the Book and each Ledger account its id. */
export function newBook(userId: Id, newId: () => Id): Book {
  return {
    id: newId(),
    userId,
    openingBalanceId: newId(),
    incomeId: newId(),
    correctionId: newId(),
  };
}
