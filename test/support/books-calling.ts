import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import type { Backend } from './backend.js';

/**
 * The backend's Books, which call this after each Book and each Ledger account they add. A test of
 * two requests at once pauses one of them there.
 */
export function booksCalling(backend: Backend, afterAdding: () => Promise<void>): BookRepository {
  const books = backend.get<BookRepository>(BOOK_REPOSITORY);
  const then = async <T>(adding: Promise<T>): Promise<T> => {
    const added = await adding;
    await afterAdding();
    return added;
  };
  return {
    addIfMissing: (book) => then(books.addIfMissing(book)),
    addOpening: (opening) => books.addOpening(opening),
    openingOf: (accountId) => books.openingOf(accountId),
    addPostings: (openingId, postings) => books.addPostings(openingId, postings),
    ledgerAccountOf: (accountId) => books.ledgerAccountOf(accountId),
    addUntrackedMoneyLedgerAccountIfMissing: (added) =>
      then(books.addUntrackedMoneyLedgerAccountIfMissing(added)),
    addCategoryTotalLedgerAccountIfMissing: (added) =>
      then(books.addCategoryTotalLedgerAccountIfMissing(added)),
    addBalanceLedgerAccountIfMissing: (added) =>
      then(books.addBalanceLedgerAccountIfMissing(added)),
  };
}
