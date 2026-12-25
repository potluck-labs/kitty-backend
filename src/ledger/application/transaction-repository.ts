import type { Transaction } from '../domain/transaction.js';

/** Saves Transactions with their revisions and Postings. */
export interface TransactionRepository {
  /** Saves a new Transaction whole, at its first revision. Run it in a unit of work. */
  add(transaction: Transaction): Promise<void>;
}

export const TRANSACTION_REPOSITORY = Symbol('TransactionRepository');
