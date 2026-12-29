import type { AccountSums } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import type { Account, User } from '../domain/user.js';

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
  sums: ReadonlyMap<Id, AccountSums>,
): AccountView {
  const { balance, openingBalance } = sumsOf(user, account, sums);
  return {
    id: account.id,
    name: account.name,
    balance,
    openingBalance,
    isDefault: account.id === user.defaultAccountId,
    isUntracked: account.id === user.untrackedMoneyId,
    closedAt: account.closedAt,
  };
}

/**
 * The sums of one of the User's Accounts, out of what `LedgerFrontDesk.balancesOf` returned.
 * Throws when an Account that must have Postings has none.
 */
export function sumsOf(
  user: User,
  account: Account,
  sums: ReadonlyMap<Id, AccountSums>,
): AccountSums {
  const accountSums = sums.get(account.id);
  if (accountSums !== undefined) return accountSums;
  // Untracked money has no Postings until a Transaction moves money on it. Every other Account has
  // had its opening ones since it was added (local ADR 0007).
  if (account.id === user.untrackedMoneyId) return { balance: 0, openingBalance: null };
  throw new Error('An Account other than Untracked money has no Postings.');
}
