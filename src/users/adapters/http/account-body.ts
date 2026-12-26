import type { AccountView } from '../../application/account-view.js';

/** The contract's `Account`. */
export function accountBody(account: AccountView) {
  return {
    id: account.id,
    name: account.name,
    balance: account.balance,
    opening_balance: account.openingBalance,
    is_default: account.isDefault,
    is_untracked: account.isUntracked,
    closed_at: account.closedAt,
  };
}
