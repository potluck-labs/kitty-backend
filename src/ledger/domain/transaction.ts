import type { Id } from '../../shared/ids.js';
import { type FieldError, NotFound, ValidationFailed } from '../../shared/refusals.js';
import { transactionDate } from '../../shared/transaction-date.js';
import { correctionPostings } from './correction.js';
import type { PlacedPosting } from './planned-posting.js';
import type { LedgerSide, TransactionPosting } from './posting.js';
import type { GroupMember, OwnAccount, SeenGroup, Sender } from './sender.js';
import type { Split } from './split.js';

/** The most characters a Note has, counted as code points, as `char_length` does. */
const MAX_NOTE_LENGTH = 200;

/** How far after the backend's clock a Transaction may happen, because a Channel's can run ahead. */
const MAX_MILLISECONDS_AHEAD = 5 * 60 * 1000;

/** Any recorded movement of money, at its current revision. An aggregate root of the module. */
export interface Transaction {
  readonly id: Id;
  readonly kind: 'expense' | 'income' | 'loan' | 'settlement' | 'transfer';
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
  /** Each User's Postings on it sum to zero, with or without its corrections. */
  readonly postings: readonly TransactionPosting[];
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
export function ownAccount(sender: Sender, id: Id): OwnAccount {
  const account = sender.accounts.find((candidate) => candidate.id === id);
  if (account === undefined) throw new NotFound();
  return account;
}

/**
 * The Account on the sender's side when they name none: their Default Account, else Untracked
 * money (ADR 0012).
 */
export function unnamedSide(sender: Sender): OwnAccount {
  if (sender.defaultAccountId !== null) return ownAccount(sender, sender.defaultAccountId);
  const untracked = sender.accounts.find(({ isUntracked }) => isUntracked);
  if (untracked === undefined) throw new Error('The sender has no Untracked money.');
  return untracked;
}

/** A User who records or reads a Transaction, and the Groups where they are a current Member. */
export interface Seen {
  readonly userId: Id;
  readonly groups: readonly SeenGroup[];
}

/**
 * The User's Group with this id, and their own Member in it. Throws `NotFound` for any other id:
 * a Group where they are not a current Member, or one that never existed.
 */
export function ownGroup(
  { userId, groups }: Seen,
  id: Id,
): { group: SeenGroup; ownMember: GroupMember } {
  const group = groups.find((candidate) => candidate.id === id);
  const ownMember = group?.members.find((member) => member.userId === userId);
  if (group === undefined || ownMember === undefined) throw new NotFound();
  return { group, ownMember };
}

/** What decides the times and the date of a new Transaction, besides its fields. */
export interface RecordingTime {
  /** The sender's, which decides the Transaction date (ADR 0014). */
  readonly timeZone: string;
  readonly now: Date;
}

/** What a new Transaction with no Group needs besides its fields and its `LedgerSides`. */
export interface RecordingContext extends RecordingTime {
  /** The one in the sender's Book, on the other side of every correction (ADR 0012). */
  readonly correctionLedgerAccountId: Id;
}

/** Where a Transaction's amount goes to, and where it comes from. */
export interface LedgerSides {
  readonly to: LedgerSide;
  readonly from: LedgerSide;
}

/** What sets the kinds apart: the Group, if there is one, and what only an Expense says. */
type KindFields = Pick<Transaction, 'kind' | 'groupId' | 'recordedByMemberId'> &
  Pick<Revision, 'categoryId' | 'merchant' | 'split'>;

/**
 * A Transaction of any kind, at revision 1, with these Postings, which sum to zero in each Book.
 * Each one on an Account which opened later gets its correction in the same Book (ADR 0012). The
 * check of its kind has passed on the fields. `newId` gives everything new its id.
 */
export function newTransaction(
  { kind, groupId, recordedByMemberId, categoryId, merchant, split }: KindFields,
  fields: TransactionFields,
  { postings, timeZone, now }: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Transaction {
  const happenedAt = fields.happenedAt ?? now;
  return {
    id: newId(),
    kind,
    groupId,
    recordedByMemberId,
    recordedAt: now,
    revision: {
      number: 1,
      authorMemberId: recordedByMemberId,
      recordedAt: now,
      happenedAt,
      happenedOn: transactionDate(happenedAt, timeZone),
      note: fields.note,
      categoryId,
      merchant,
      split,
      postings: [
        ...postings.map(({ ledgerAccountId, amount }) => ({
          id: newId(),
          ledgerAccountId,
          amount,
          isCorrection: false,
        })),
        ...postings.flatMap(({ amount, correctionLedgerAccountId, ...side }) =>
          correctionPostings(side, amount, { happenedAt, correctionLedgerAccountId }, newId),
        ),
      ],
    },
  };
}

/**
 * A Transaction at revision 1 that touches only one User's money, so it has no Group (local ADR
 * 0009).
 */
export function newTransactionWithNoGroup(
  kind: 'income' | 'transfer',
  fields: TransactionFields,
  { to, from, correctionLedgerAccountId, ...time }: LedgerSides & RecordingContext,
  newId: () => Id,
): Transaction {
  const { amount } = fields;
  return newTransaction(
    {
      kind,
      groupId: null,
      recordedByMemberId: null,
      categoryId: null,
      merchant: null,
      split: null,
    },
    fields,
    {
      postings: [
        { ...to, amount, correctionLedgerAccountId },
        // Subtracted from 0, as in `bothSides`.
        { ...from, amount: 0 - amount, correctionLedgerAccountId },
      ],
      ...time,
    },
    newId,
  );
}
