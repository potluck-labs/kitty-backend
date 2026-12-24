import type { Id } from '../../shared/ids.js';
import type { Account, User } from '../domain/user.js';

/** What the ledger's front desk says an Account's Postings sum to, in cents. */
interface Sums {
  readonly balance: number;
  readonly openingBalance: number | null;
}

/** One of the User's Accounts with its Account balance, as every use case returns it. */
export interface AccountView {
  id: Id;
  name: string;
  /** The sum of the Account's Postings, in cents. */
  balance: number;
  /** In cents. `null` for Untracked money, which has none. */
  openingBalance: number | null;
  isDefault: boolean;
  isUntracked: boolean;
  /** `null` while the Account is open. */
  closedAt: Date | null;
}

/**
 * The view of one of the User's Accounts. `sums` is what `LedgerFrontDesk.balancesOf` returned
 * for it, and can hold other Accounts too.
 */
export function accountView(
  user: User,
  account: Account,
  sums: ReadonlyMap<Id, Sums>,
): AccountView {
  const isUntracked = account.id === user.untrackedMoneyId;
  // Untracked money has no Postings until something is recorded on it. Every other Account has
  // had its opening ones since it was added (local ADR 0007).
  const untrackedAtZero = { balance: 0, openingBalance: null };
  const accountSums = sums.get(account.id) ?? (isUntracked ? untrackedAtZero : undefined);
  if (accountSums === undefined) {
    throw new Error('An Account other than Untracked money has no Postings.');
  }
  return {
    id: account.id,
    name: account.name,
    balance: accountSums.balance,
    openingBalance: accountSums.openingBalance,
    isDefault: account.id === user.defaultAccountId,
    isUntracked,
    closedAt: account.closedAt,
  };
}
