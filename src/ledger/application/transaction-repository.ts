import type { Id } from '../../shared/ids.js';
import type { RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Transaction } from '../domain/transaction.js';

/** Saves and loads Transactions with their revisions and Postings. */
export interface TransactionRepository {
  /** Saves a new Transaction whole, at its first revision. Run it in a unit of work. */
  add(transaction: Transaction): Promise<void>;
  /**
   * The Transaction with this id, at its current revision, or undefined. It says nothing about who
   * may read it. In a unit of work, it finds what that has added.
   */
  findById(id: Id): Promise<RecordedTransaction | undefined>;
}

export const TRANSACTION_REPOSITORY = Symbol('TransactionRepository');
