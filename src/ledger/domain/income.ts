import type { Id } from '../../shared/ids.js';
import { AccountClosed, ValidationFailed } from '../../shared/refusals.js';
import type { BookOwner } from './book.js';
import type { AccountToPostOn, PlacedPosting, PlannedPosting } from './planned-posting.js';
import type { OwnAccount, Sender } from './sender.js';
import {
  fieldErrors,
  newTransactionWithNoGroup,
  ownAccount,
  type RecordingTime,
  refuseInvalid,
  type Transaction,
  type TransactionFields,
} from './transaction.js';

export interface IncomeFields extends TransactionFields {
  /**
   * The Account the money enters. Undefined for the Default Account, or on an edit for the Account it
   * is on now.
   */
  readonly accountId: Id | undefined;
}

/**
 * Checks every rule on an Income, and gives the Account it goes into. Throws a named error for an
 * Account that isn't the sender's, for fields that break a rule, and for a Closed Account, in this
 * order.
 *
 * @param currentAccountId On an edit, the Account it is on now. It stays when the edit names none,
 *   also when it is closed.
 */
export function checkIncome(
  { accountId, ...fields }: IncomeFields,
  sender: Sender,
  now: Date,
  currentAccountId?: Id,
): OwnAccount {
  const wanted = accountId ?? currentAccountId ?? sender.defaultAccountId;
  const account = wanted === null ? undefined : ownAccount(sender, wanted);
  const errors = fieldErrors(fields, now);
  if (account === undefined) {
    throw new ValidationFailed([{ field: 'account_id', code: 'no_account' }, ...errors]);
  }
  if (account.isUntracked) errors.push({ field: 'account_id', code: 'account_is_untracked' });
  refuseInvalid(errors);
  // The Default Account is never closed, so one that the sender didn't name is the current one.
  if (account.isClosed && accountId !== undefined) throw new AccountClosed();
  return account;
}

/**
 * The Postings of an Income (ADR 0004): the amount goes on the owner's Account, and it comes from
 * their Income Ledger account. `checkIncome` has checked the fields.
 */
export function incomePostings(
  { amount }: IncomeFields,
  account: AccountToPostOn,
  owner: BookOwner,
): PlannedPosting[] {
  return [
    { owner, on: { kind: 'account', account }, amount },
    // Subtracted from 0, as in `bothSides`.
    { owner, on: { kind: 'income' }, amount: 0 - amount },
  ];
}

/** An Income at revision 1, with the Postings that `incomePostings` planned. */
export function newIncome(
  fields: IncomeFields,
  recorded: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Transaction {
  return newTransactionWithNoGroup('income', fields, recorded, newId);
}
