import type { Id } from '../../shared/ids.js';
import type { RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Revision, Transaction } from '../domain/transaction.js';

/** Saves and loads Transactions with their revisions and Postings. */
export interface TransactionRepository {
  /** Saves a new Transaction whole, at its first revision. Run it in a unit of work. */
  add(transaction: Transaction): Promise<void>;
  /**
   * Adds the next revision to a Transaction that is already saved, with its Postings. Nothing that is
   * stored changes (ADR 0004). Run it in the unit of work that locked the Transaction.
   */
  addRevision(transactionId: Id, revision: Revision): Promise<void>;
  /**
   * Marks a Transaction as deleted, at the time of this revision, and adds the revision, which cancels
   * the last one. Run it in the unit of work that locked the Transaction.
   */
  addDeletion(transactionId: Id, deletion: Revision): Promise<void>;
  /**
   * The Transaction with this id, at its current revision, or undefined. It says nothing about who
   * may read it. In a unit of work, it finds what that has added. A deleted one comes back at its
   * last revision before the delete, with that revision's Postings.
   */
  findById(id: Id): Promise<RecordedTransaction | undefined>;
  /**
   * The same as `findById`, and holds the Transaction until the unit of work ends, so no other
   * request can change it meanwhile. It gives the revision that is current once it has the lock.
   * Lock the sender's User before it (local ADR 0008).
   */
  lockById(id: Id): Promise<RecordedTransaction | undefined>;
}

export const TRANSACTION_REPOSITORY = Symbol('TransactionRepository');
