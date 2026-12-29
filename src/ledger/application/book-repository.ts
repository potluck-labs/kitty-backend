import type { Id } from '../../shared/ids.js';
import type { AccountOpening } from '../domain/account-opening.js';
import type {
  BalanceLedgerAccount,
  Book,
  CategoryLedgerAccount,
  UntrackedMoneyLedgerAccount,
} from '../domain/book.js';
import type { Posting } from '../domain/posting.js';

/** Saves Books with their Ledger accounts and Postings. */
export interface BookRepository {
  /**
   * Saves a new Book with its Ledger accounts, unless the User or Placeholder Member it belongs to
   * already has one. Returns the Book they have now, which is another one when they had it before
   * or another request added it at the same time. Run it in a unit of work.
   *
   * This and each method below that adds what is missing waits for another request that is adding
   * the same one. So a request that needs several uses `placePostings`, which has one fixed order.
   */
  addIfMissing(book: Book): Promise<Book>;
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
  /**
   * Saves the Ledger account of a person's Untracked money, unless it has one already. Returns the
   * id of the one it has now, which is another one when it had it before or another request added
   * it at the same time. No opening makes this one, so call it before money moves on Untracked
   * money. For every other Account, use `ledgerAccountOf`.
   */
  addUntrackedMoneyLedgerAccountIfMissing(ledgerAccount: UntrackedMoneyLedgerAccount): Promise<Id>;
  /**
   * Saves the Ledger account of a person's Category total for one Category, unless their Book has it
   * already. Returns the id of the one it has now, as `addUntrackedMoneyLedgerAccountIfMissing`
   * does.
   */
  addCategoryTotalLedgerAccountIfMissing(ledgerAccount: CategoryLedgerAccount): Promise<Id>;
  /**
   * Saves the Ledger account of a person's Shared or Loan balance with one other Member, unless
   * their Book has it already. Returns the id of the one it has now, as
   * `addUntrackedMoneyLedgerAccountIfMissing` does.
   */
  addBalanceLedgerAccountIfMissing(ledgerAccount: BalanceLedgerAccount): Promise<Id>;
}

export const BOOK_REPOSITORY = Symbol('BookRepository');
