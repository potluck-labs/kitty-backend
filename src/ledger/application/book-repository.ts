import type { AccountOpening } from '../domain/account-opening.js';
import type { Book, NewBook } from '../domain/book.js';

/** Saves Books with their Ledger accounts and Postings. */
export interface BookRepository {
  /**
   * Saves a new Book with its Ledger accounts, unless its User already has one. Returns the Book
   * the User has now, which is another one when they had it before or another request added it at
   * the same time. Run it in a unit of work.
   */
  addIfMissing(book: NewBook): Promise<Book>;
  /** Saves an Account's opening with its Ledger account and Postings. Run it in a unit of work. */
  addOpening(opening: AccountOpening): Promise<void>;
}

export const BOOK_REPOSITORY = Symbol('BookRepository');
