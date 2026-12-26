import type { Id } from '../../shared/ids.js';

/** What an Account's Postings sum to, in cents. */
export interface AccountSums {
  /** The Account balance: the sum of all its Postings, the opening balance included. */
  readonly balance: number;
  /** The sum of the Postings on its opening, or `null` when it has none, as Untracked money. */
  readonly openingBalance: number | null;
}

/**
 * Reads what the Postings on an Account say about it, such as its Account balance. It is not on
 * `BookRepository`, because a repository only saves and loads (ADR 0007).
 */
export interface AccountBalances {
  /** The sums of these Accounts, by Account id. An Account with no Postings is not in the map. */
  balancesOf(accountIds: readonly Id[]): Promise<Map<Id, AccountSums>>;
  /**
   * Whether any Transaction has a Posting on this Account. Its sums can't tell, because the
   * Postings of its Transactions can cancel out.
   */
  hasTransactions(accountId: Id): Promise<boolean>;
}

export const ACCOUNT_BALANCES = Symbol('AccountBalances');
