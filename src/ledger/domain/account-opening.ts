import type { Id } from '../../shared/ids.js';
import type { Book } from './book.js';
import { bothSides, type Posting } from './posting.js';

/** An Account's opening, with its Ledger account and its opening balance (local ADR 0007). */
export interface AccountOpening {
  readonly id: Id;
  readonly bookId: Id;
  readonly accountId: Id;
  /** The Account's own Ledger account. */
  readonly ledgerAccountId: Id;
  /** The Book's Ledger account on the other side of the opening balance. */
  readonly openingBalanceLedgerAccountId: Id;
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
  const ledgerAccounts = {
    ledgerAccountId: newId(),
    openingBalanceLedgerAccountId: book.openingBalanceLedgerAccountId,
  };
  return {
    id: newId(),
    bookId: book.id,
    accountId,
    ...ledgerAccounts,
    openedOn,
    postings: openingPostings(ledgerAccounts, openingBalance, newId),
  };
}

/**
 * The Postings to add to an opening so that its opening balance is this amount from now on: two
 * that cancel the amount in force, and two with the new one (ADR 0012). None when it is this
 * amount already. `newId` gives each its id.
 */
export function changeOpeningBalance(
  opening: AccountOpening,
  openingBalance: number,
  newId: () => Id,
): Posting[] {
  // Every amount before the one in force was cancelled, so all of them sum to it.
  const current = opening.postings
    .filter(({ ledgerAccountId }) => ledgerAccountId === opening.ledgerAccountId)
    .reduce((sum, { amount }) => sum + amount, 0);
  if (current === openingBalance) return [];
  return [
    ...openingPostings(opening, 0 - current, newId),
    ...openingPostings(opening, openingBalance, newId),
  ];
}

/** This amount on the Account's Ledger account, and its opposite on the Opening balance one. */
function openingPostings(
  ledgerAccounts: Pick<AccountOpening, 'ledgerAccountId' | 'openingBalanceLedgerAccountId'>,
  amount: number,
  newId: () => Id,
): Posting[] {
  const { ledgerAccountId: to, openingBalanceLedgerAccountId: from } = ledgerAccounts;
  return bothSides({ to, from, amount }, newId);
}
