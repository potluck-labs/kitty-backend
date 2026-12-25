import type { Id } from '../../shared/ids.js';
import { AccountClosed, ValidationFailed } from '../../shared/refusals.js';
import type { Sender, SenderAccount } from './sender.js';
import {
  fieldErrors,
  type LedgerSides,
  newTransactionWithNoGroup,
  ownAccount,
  type RecordingTime,
  refuseInvalid,
  type Transaction,
  type TransactionFields,
} from './transaction.js';

export interface IncomeFields extends TransactionFields {
  /** The Account the money enters. Undefined for the Default Account. */
  readonly accountId: Id | undefined;
}

/**
 * Checks every rule on an Income, and gives the Account it goes into. Throws a named error for an
 * Account that isn't the sender's, for fields that break a rule, and for a Closed Account, in this
 * order.
 */
export function checkIncome(
  { accountId, ...fields }: IncomeFields,
  sender: Sender,
  now: Date,
): SenderAccount {
  const wanted = accountId ?? sender.defaultAccountId;
  const account = wanted === null ? undefined : ownAccount(sender, wanted);
  const errors = fieldErrors(fields, now);
  if (account === undefined) {
    throw new ValidationFailed([{ field: 'account_id', code: 'no_account' }, ...errors]);
  }
  if (account.isUntracked) errors.push({ field: 'account_id', code: 'account_is_untracked' });
  refuseInvalid(errors);
  if (account.isClosed) throw new AccountClosed();
  return account;
}

/**
 * An Income at revision 1: the amount on the Account's Ledger account, and its opposite on the
 * Income one (ADR 0004). `checkIncome` has checked the fields.
 */
export function newIncome(
  fields: IncomeFields,
  {
    to,
    incomeLedgerAccountId,
    correctionLedgerAccountId,
    timeZone,
    now,
  }: Omit<LedgerSides, 'from'> & { incomeLedgerAccountId: Id } & RecordingTime,
  newId: () => Id,
): Transaction {
  return newTransactionWithNoGroup(
    'income',
    fields,
    {
      to,
      from: { ledgerAccountId: incomeLedgerAccountId, openedAt: null },
      correctionLedgerAccountId,
      timeZone,
      now,
    },
    newId,
  );
}
