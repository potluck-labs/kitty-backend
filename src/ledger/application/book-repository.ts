import type { Id } from '../../shared/ids.js';
import type { AccountOpening } from '../domain/account-opening.js';
import type { Book, NewBook } from '../domain/book.js';
import type { Posting } from '../domain/posting.js';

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
  /**
   * The Account's opening with all its Postings, in no promised order. Fails for an Account that
   * has no opening, as Untracked money.
   */
  openingOf(accountId: Id): Promise<AccountOpening>;
  /** Adds one or more Postings to an opening that is already saved. */
  addPostings(openingId: Id, postings: readonly Posting[]): Promise<void>;
  /**
   * The Account's own Ledger account. Fails for an Account that has none yet. Every Account but
   * Untracked money gets one when it opens.
   */
  ledgerAccountOf(accountId: Id): Promise<Id>;
}

export const BOOK_REPOSITORY = Symbol('BookRepository');
