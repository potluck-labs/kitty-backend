import type { Id } from '../../shared/ids.js';
import {
  AccountClosed,
  type FieldError,
  NotFound,
  ValidationFailed,
} from '../../shared/refusals.js';
import { transactionDate } from '../../shared/transaction-date.js';
import { bothSides, type Posting } from './posting.js';
import type { Sender, SenderAccount } from './sender.js';

/** The most characters a Note has, counted as code points, as `char_length` does. */
const MAX_NOTE_LENGTH = 200;

/** How far after the backend's clock a Transaction may happen, because a Channel's can run ahead. */
const MAX_MILLISECONDS_AHEAD = 5 * 60 * 1000;

/** Any recorded movement of money, at its current revision. An aggregate root of the module. */
export interface Transaction {
  readonly id: Id;
  readonly kind: 'income';
  /** `null` when it touches only one User's money, as an Income does (local ADR 0009). */
  readonly groupId: Id | null;
  /** The Member who recorded it, or `null` when it has no Group. */
  readonly recordedByMemberId: Id | null;
  readonly recordedAt: Date;
  readonly revision: Revision;
}

/** What a Transaction says from one change to the next. A revision never changes. */
export interface Revision {
  /** 1 for the first. */
  readonly number: number;
  /**
   * The Member who wrote it, or `null` when the Transaction has no Group. The database doesn't
   * check this (local ADR 0009).
   */
  readonly authorMemberId: Id | null;
  readonly recordedAt: Date;
  readonly happenedAt: Date;
  /** The Transaction date, as `YYYY-MM-DD`. Computed once, so it never changes (ADR 0014). */
  readonly happenedOn: string;
  readonly note: string | null;
  /** Each User's Postings on it sum to zero. */
  readonly postings: readonly Posting[];
}

/** The fields that every kind of Transaction has, as the User sent them. */
export interface TransactionFields {
  /** In cents. */
  readonly amount: number;
  readonly note: string | null;
  /** Undefined when the User gave none, so it happened when it is recorded. */
  readonly happenedAt: Date | undefined;
}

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

/** Every field that breaks a rule which all kinds of Transaction share. */
function fieldErrors({ amount, note, happenedAt }: TransactionFields, now: Date): FieldError[] {
  const errors: FieldError[] = [];
  if (amount <= 0) errors.push({ field: 'amount', code: 'amount_not_positive' });
  if (note !== null && Array.from(note).length > MAX_NOTE_LENGTH) {
    errors.push({ field: 'note', code: 'note_too_long' });
  }
  if (happenedAt !== undefined && happenedAt.getTime() > now.getTime() + MAX_MILLISECONDS_AHEAD) {
    errors.push({ field: 'happened_at', code: 'happened_at_in_future' });
  }
  return errors;
}

/** Throws `ValidationFailed` with all of these errors, or does nothing when there are none. */
function refuseInvalid(errors: readonly FieldError[]): void {
  const [first, ...others] = errors;
  if (first !== undefined) throw new ValidationFailed([first, ...others]);
}

/**
 * The sender's own Account with this id. Throws `NotFound` for any other id: another User's
 * Account, one the sender deleted, or one that never existed.
 */
function ownAccount(sender: Sender, id: Id): SenderAccount {
  const account = sender.accounts.find((candidate) => candidate.id === id);
  if (account === undefined) throw new NotFound();
  return account;
}

/**
 * An Income at revision 1: the amount on the Account's Ledger account, and its opposite on the
 * Income one (ADR 0004). `checkIncome` has checked the fields. `newId` gives everything new its
 * id.
 *
 * One from before its Account's opening gets no correction Posting yet (ADR 0012). Ticket #44
 * adds it.
 */
export function newIncome(
  fields: IncomeFields,
  {
    ledgerAccountId,
    incomeLedgerAccountId,
    timeZone,
    now,
  }: { ledgerAccountId: Id; incomeLedgerAccountId: Id; timeZone: string; now: Date },
  newId: () => Id,
): Transaction {
  const happenedAt = fields.happenedAt ?? now;
  return {
    id: newId(),
    kind: 'income',
    groupId: null,
    recordedByMemberId: null,
    recordedAt: now,
    revision: {
      number: 1,
      authorMemberId: null,
      recordedAt: now,
      happenedAt,
      happenedOn: transactionDate(happenedAt, timeZone),
      note: fields.note,
      postings: bothSides(
        { to: ledgerAccountId, from: incomeLedgerAccountId, amount: fields.amount },
        newId,
      ),
    },
  };
}
