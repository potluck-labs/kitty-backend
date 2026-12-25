import type { Id } from '../../shared/ids.js';

/** A User's Book. */
export interface Book {
  readonly id: Id;
  readonly userId: Id;
  /** The Ledger account on the other side of every opening balance. */
  readonly openingBalanceLedgerAccountId: Id;
  /** The Ledger account that Income comes from. */
  readonly incomeLedgerAccountId: Id;
}

/** A Book that isn't saved yet, with all the fixed Ledger accounts a Book has (local ADR 0006). */
export interface NewBook extends Book {
  /** The Ledger account on the other side of every correction (ADR 0012). */
  readonly correctionLedgerAccountId: Id;
}

/** The Ledger account of a User's Untracked money, in their Book. */
export interface UntrackedMoneyLedgerAccount {
  readonly id: Id;
  readonly bookId: Id;
  /** The Account that is the User's Untracked money. */
  readonly accountId: Id;
}

/** The Ledger account of a User's Category total for one Category, in their Book. */
export interface CategoryLedgerAccount {
  readonly id: Id;
  readonly bookId: Id;
  readonly categoryId: Id;
}

/** A new Book for a User. `newId` gives the Book and each Ledger account its id. */
export function newBook(userId: Id, newId: () => Id): NewBook {
  return {
    id: newId(),
    userId,
    openingBalanceLedgerAccountId: newId(),
    incomeLedgerAccountId: newId(),
    correctionLedgerAccountId: newId(),
  };
}
