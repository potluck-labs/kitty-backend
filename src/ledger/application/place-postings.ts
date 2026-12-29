import { byKey } from '../../shared/by-key.js';
import type { Id } from '../../shared/ids.js';
import { type Book, newBook } from '../domain/book.js';
import type {
  PlacedPosting,
  PlannedLedgerAccount,
  PlannedPosting,
} from '../domain/planned-posting.js';
import type { BookRepository } from './book-repository.js';

/**
 * Finds the Ledger account of each planned Posting, and makes the Books and Ledger accounts that
 * are missing. It gives the Postings back in the order they came. Run it in a unit of work, once.
 *
 * Two Transactions at once can make the same ones, and then one waits for the other. So it always
 * makes them in one fixed order: first every Book, by the id of who it belongs to, then every
 * Ledger account, by that id and what it holds. In any other order, each of the two could wait for
 * the other.
 */
export async function placePostings(
  books: BookRepository,
  planned: readonly PlannedPosting[],
  newId: () => Id,
): Promise<PlacedPosting[]> {
  const bookByOwner = new Map<Id, Book>();
  for (const { owner } of planned.toSorted(byKey(({ owner }) => owner.id))) {
    if (bookByOwner.has(owner.id)) continue;
    // Its id can be another one than the new Book's, so nothing may be sorted by a Book's id.
    bookByOwner.set(owner.id, await books.addIfMissing(newBook(owner, newId)));
  }

  const placed = new Map<PlannedPosting, PlacedPosting>();
  for (const posting of planned.toSorted(byKey(({ owner, on }) => `${owner.id} ${keyOf(on)}`))) {
    const { owner, on, amount } = posting;
    const book = found(bookByOwner.get(owner.id));
    placed.set(posting, {
      ledgerAccountId: await ledgerAccountOf(books, on, book, newId),
      openedAt: on.kind === 'account' ? on.account.openedAt : null,
      amount,
      correctionLedgerAccountId: book.correctionLedgerAccountId,
    });
  }
  return planned.map((posting) => found(placed.get(posting)));
}

function ledgerAccountOf(
  books: BookRepository,
  on: PlannedLedgerAccount,
  { id: bookId, incomeLedgerAccountId }: Book,
  newId: () => Id,
): Promise<Id> {
  switch (on.kind) {
    case 'account': {
      // Only Untracked money can have none yet, because every other Account gets it on opening.
      const { id: accountId, isUntracked } = on.account;
      return isUntracked
        ? books.addUntrackedMoneyLedgerAccountIfMissing({ id: newId(), bookId, accountId })
        : books.ledgerAccountOf(accountId);
    }
    case 'category':
      return books.addCategoryTotalLedgerAccountIfMissing({
        id: newId(),
        bookId,
        categoryId: on.categoryId,
      });
    case 'income':
      return Promise.resolve(incomeLedgerAccountId);
    case 'shared':
    case 'loan':
      return books.addBalanceLedgerAccountIfMissing({
        id: newId(),
        bookId,
        balance: on.kind,
        otherMemberId: on.otherMemberId,
      });
  }
}

/** Tells apart the Ledger accounts of one Book, and is the same in every Transaction. */
function keyOf(on: PlannedLedgerAccount): string {
  switch (on.kind) {
    case 'account':
      return `${on.kind} ${on.account.id}`;
    case 'category':
      return `${on.kind} ${on.categoryId}`;
    case 'income':
      return on.kind;
    case 'shared':
    case 'loan':
      return `${on.kind} ${on.otherMemberId}`;
  }
}

/** What a map holds for a key that was put in above. */
function found<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('A planned Posting has no Book or Ledger account.');
  return value;
}
