import type { Id } from '../../shared/ids.js';

/**
 * Reads Account balances. It is not on `BookRepository`, because a repository only saves and
 * loads (ADR 0007).
 */
export interface AccountBalances {
  /**
   * The Account balances of these Accounts, by Account id: the sum of each one's Postings, in
   * cents. An Account with no Postings is not in the map.
   */
  balancesOf(accountIds: readonly Id[]): Promise<Map<Id, number>>;
}

export const ACCOUNT_BALANCES = Symbol('AccountBalances');
