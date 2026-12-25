import type { Id } from '../../shared/ids.js';
import { AccountClosed } from '../../shared/refusals.js';
import type { Sender, SenderAccount } from './sender.js';
import {
  fieldErrors,
  newTransactionWithNoGroup,
  ownAccount,
  refuseInvalid,
  type Transaction,
  type TransactionFields,
} from './transaction.js';

export interface TransferFields extends TransactionFields {
  /** The Account the money leaves. */
  readonly fromAccountId: Id;
  /** The Account the money enters. */
  readonly toAccountId: Id;
}

/** The two Accounts of a Transfer. */
export interface TransferAccounts {
  readonly from: SenderAccount;
  readonly to: SenderAccount;
}

/**
 * Checks every rule on a Transfer, and gives its two Accounts. Throws a named error for an Account
 * that isn't the sender's, for fields that break a rule, and for a Closed Account, in this order.
 */
export function checkTransfer(
  { fromAccountId, toAccountId, ...fields }: TransferFields,
  sender: Sender,
  now: Date,
): TransferAccounts {
  const from = ownAccount(sender, fromAccountId);
  const to = ownAccount(sender, toAccountId);
  const errors = fieldErrors(fields, now);
  if (from.isUntracked) errors.push({ field: 'from_account_id', code: 'account_is_untracked' });
  // The contract gives each field one error. Untracked money on both sides is the same Account
  // too, but neither side may be it, so that is what both fields say.
  if (to.isUntracked) {
    errors.push({ field: 'to_account_id', code: 'account_is_untracked' });
  } else if (to.id === from.id) {
    errors.push({ field: 'to_account_id', code: 'same_account' });
  }
  refuseInvalid(errors);
  if (from.isClosed || to.isClosed) throw new AccountClosed();
  return { from, to };
}

/**
 * A Transfer at revision 1: the amount on the Ledger account of the Account it goes to, and its
 * opposite on that of the Account it comes from (ADR 0004). `checkTransfer` has checked the
 * fields.
 */
export function newTransfer(
  fields: TransferFields,
  recorded: {
    toLedgerAccountId: Id;
    fromLedgerAccountId: Id;
    timeZone: string;
    now: Date;
  },
  newId: () => Id,
): Transaction {
  return newTransactionWithNoGroup('transfer', fields, recorded, newId);
}
