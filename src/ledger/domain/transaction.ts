import type { Id } from '../../shared/ids.js';
import { type FieldError, NotFound, ValidationFailed } from '../../shared/refusals.js';
import { transactionDate } from '../../shared/transaction-date.js';
import { bothSides, type Posting } from './posting.js';
import type { Sender, SenderAccount } from './sender.js';
import type { Split } from './split.js';

/** The most characters a Note has, counted as code points, as `char_length` does. */
const MAX_NOTE_LENGTH = 200;

/** How far after the backend's clock a Transaction may happen, because a Channel's can run ahead. */
const MAX_MILLISECONDS_AHEAD = 5 * 60 * 1000;

/** Any recorded movement of money, at its current revision. An aggregate root of the module. */
export interface Transaction {
  readonly id: Id;
  readonly kind: 'expense' | 'income' | 'transfer';
  /** `null` on a Transfer or an Income, which touch only one User's money (local ADR 0009). */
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
  /** The Category of an Expense. `null` on every other kind, as are the next two. */
  readonly categoryId: Id | null;
  /** The Merchant of an Expense, as typed, or `null` when it names none. */
  readonly merchant: string | null;
  /** How an Expense is split, in the form it was sent. */
  readonly split: Split | null;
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

/** Every field that breaks a rule which all kinds of Transaction share. */
export function fieldErrors(
  { amount, note, happenedAt }: TransactionFields,
  now: Date,
): FieldError[] {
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
export function refuseInvalid(errors: readonly FieldError[]): void {
  const [first, ...others] = errors;
  if (first !== undefined) throw new ValidationFailed([first, ...others]);
}

/**
 * The sender's own Account with this id. Throws `NotFound` for any other id: another User's
 * Account, one the sender deleted, or one that never existed.
 */
export function ownAccount(sender: Sender, id: Id): SenderAccount {
  const account = sender.accounts.find((candidate) => candidate.id === id);
  if (account === undefined) throw new NotFound();
  return account;
}

/**
 * What revision 1 says on every kind of Transaction. `timeZone` is the sender's, which decides the
 * Transaction date (ADR 0014).
 */
export function firstRevision(
  fields: TransactionFields,
  { timeZone, now }: { timeZone: string; now: Date },
): Pick<Revision, 'number' | 'recordedAt' | 'happenedAt' | 'happenedOn' | 'note'> {
  const happenedAt = fields.happenedAt ?? now;
  return {
    number: 1,
    recordedAt: now,
    happenedAt,
    happenedOn: transactionDate(happenedAt, timeZone),
    note: fields.note,
  };
}

/**
 * A Transaction at revision 1 that touches only one User's money, so it has no Group (local ADR
 * 0009). Its amount goes to one Ledger account and comes from another. The check of its kind has
 * passed on the fields. `newId` gives everything new its id.
 *
 * One from before an Account's opening gets no correction Posting yet (ADR 0012). Ticket #44
 * adds it.
 */
export function newTransactionWithNoGroup(
  kind: 'income' | 'transfer',
  fields: TransactionFields,
  {
    toLedgerAccountId,
    fromLedgerAccountId,
    timeZone,
    now,
  }: { toLedgerAccountId: Id; fromLedgerAccountId: Id; timeZone: string; now: Date },
  newId: () => Id,
): Transaction {
  return {
    id: newId(),
    kind,
    groupId: null,
    recordedByMemberId: null,
    recordedAt: now,
    revision: {
      ...firstRevision(fields, { timeZone, now }),
      authorMemberId: null,
      categoryId: null,
      merchant: null,
      split: null,
      postings: bothSides(
        { to: toLedgerAccountId, from: fromLedgerAccountId, amount: fields.amount },
        newId,
      ),
    },
  };
}
