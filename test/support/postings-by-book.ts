import { isBalanceKind } from '../../src/ledger/domain/book.js';
import type { Transaction } from '../../src/ledger/domain/transaction.js';
import type { Id } from '../../src/shared/ids.js';
import type { DescribedLedgerAccount, InMemoryBooks } from './fakes.js';

/**
 * The Postings of a Transaction by whose Book they are in, each as what its Ledger account holds
 * and its amount, such as `account bank: -450`, in alphabetical order.
 */
export function postingsByBook(
  books: InMemoryBooks,
  { revision }: Transaction,
): Record<Id, string[]> {
  const byBook: Record<Id, string[]> = {};
  for (const { ledgerAccountId, amount } of revision.postings) {
    const ledgerAccount = books.describe(ledgerAccountId);
    (byBook[ledgerAccount.ownerId] ??= []).push(`${textOf(ledgerAccount)}: ${String(amount)}`);
  }
  for (const postings of Object.values(byBook)) postings.sort();
  return byBook;
}

/** What a Ledger account holds, such as `account bank`, `shared ben-in-flat`, or `correction`. */
function textOf({ kind, heldId }: DescribedLedgerAccount): string {
  return heldId === null ? kind : `${kind} ${heldId}`;
}

/** What the Postings of a Transaction sum to in each person's Book. */
export function bookSums(books: InMemoryBooks, transaction: Transaction): Record<Id, number> {
  return sums(described(books, transaction), ({ ownerId }) => ownerId);
}

/**
 * The balance on each Ledger account between two Members, over all these Transactions, such as
 * `ana: shared ben-in-flat`.
 */
export function balanceSums(
  books: InMemoryBooks,
  transactions: readonly Transaction[],
): Record<string, number> {
  const owed = transactions
    .flatMap((transaction) => described(books, transaction))
    .filter(({ kind }) => isBalanceKind(kind));
  return sums(owed, (posting) => `${posting.ownerId}: ${textOf(posting)}`);
}

function described(books: InMemoryBooks, { revision }: Transaction) {
  return revision.postings.map(({ ledgerAccountId, amount }) => ({
    ...books.describe(ledgerAccountId),
    amount,
  }));
}

/** The sum of these amounts for each key. */
function sums<T extends { readonly amount: number }>(
  amounts: readonly T[],
  keyOf: (item: T) => string,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const item of amounts) totals[keyOf(item)] = (totals[keyOf(item)] ?? 0) + item.amount;
  return totals;
}
