import type { Id } from '../../shared/ids.js';
import type { Book } from './book.js';

/** One signed amount in cents on one Ledger account. */
export interface Posting {
  readonly id: Id;
  readonly ledgerAccountId: Id;
  readonly amount: number;
}

/** An Account's opening, with its new Ledger account and its opening balance (local ADR 0007). */
export interface AccountOpening {
  readonly id: Id;
  readonly bookId: Id;
  readonly accountId: Id;
  /** The Account's own Ledger account. */
  readonly ledgerAccountId: Id;
  /** The date the Account opened, as `YYYY-MM-DD`. It never changes. */
  readonly openedOn: string;
  /** They sum to zero. */
  readonly postings: readonly Posting[];
}

export interface NewAccountOpening {
  readonly accountId: Id;
  readonly openedOn: string;
  /** In cents. Below zero when the User owes the money, as on a credit card. */
  readonly openingBalance: number;
}

/**
 * Opens an Account in its User's Book: the opening balance on the Account's Ledger account, and
 * its opposite on the Opening balance one (ADR 0012). An opening balance of 0 gets both too.
 * `newId` gives everything new its id.
 */
export function openAccount(
  book: Book,
  { accountId, openedOn, openingBalance }: NewAccountOpening,
  newId: () => Id,
): AccountOpening {
  const ledgerAccountId = newId();
  return {
    id: newId(),
    bookId: book.id,
    accountId,
    ledgerAccountId,
    openedOn,
    postings: [
      { id: newId(), ledgerAccountId, amount: openingBalance },
      // Subtracted from 0, because negating 0 gives JavaScript's `-0`.
      {
        id: newId(),
        ledgerAccountId: book.openingBalanceLedgerAccountId,
        amount: 0 - openingBalance,
      },
    ],
  };
}
