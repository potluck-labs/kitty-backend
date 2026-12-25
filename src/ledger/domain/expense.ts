import type { Id } from '../../shared/ids.js';
import type { Random } from '../../shared/random.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../shared/refusals.js';
import type { Category } from './category.js';
import { bothSides } from './posting.js';
import type { GroupMember, Sender, SenderAccount, SenderGroup } from './sender.js';
import { computeShares, type Share, type Split, splitErrorCode } from './split.js';
import {
  fieldErrors,
  firstRevision,
  ownAccount,
  refuseInvalid,
  type Transaction,
  type TransactionFields,
} from './transaction.js';

export interface ExpenseFields extends TransactionFields {
  readonly groupId: Id;
  readonly categoryId: Id;
  /** The Payer. */
  readonly payerMemberId: Id;
  /**
   * The sender's own Account. Undefined for the Default Account, or for Untracked money when the
   * sender has none (ADR 0012).
   */
  readonly accountId: Id | undefined;
  readonly split: Split;
  /** The Merchant, as typed. */
  readonly merchant: string | null;
}

/** What `checkExpense` found: who records the Expense, and whom and what it names. */
export interface CheckedExpense {
  readonly group: SenderGroup;
  readonly category: Category;
  /** The sender's own Member in the Group. */
  readonly recordedBy: GroupMember;
  readonly payer: GroupMember;
  /** The sender's Account. */
  readonly account: SenderAccount;
}

/**
 * Checks every rule on an Expense, and gives what it found. Throws a named error for a Group, a
 * Category, or an Account that the sender can't see, for fields that break a rule, and for a
 * Closed Account, in this order.
 *
 * @param seen The sender's User id, the Groups where they are a current Member, and the Category
 *   with the id that the Expense names, whichever Group it belongs to.
 */
export function checkExpense(
  { groupId, payerMemberId, accountId, ...fields }: ExpenseFields,
  sender: Sender,
  seen: { userId: Id; groups: readonly SenderGroup[]; category: Category | undefined },
  now: Date,
): CheckedExpense {
  const group = seen.groups.find(({ id }) => id === groupId);
  const recordedBy = group?.members.find(({ userId }) => userId === seen.userId);
  if (group === undefined || recordedBy === undefined) throw new NotFound();
  const { category } = seen;
  if (category === undefined || !seen.groups.some(({ id }) => id === category.groupId)) {
    throw new NotFound();
  }
  const account = sendersSide(sender, accountId);

  const errors = fieldErrors(fields, now);
  if (category.groupId !== group.id) {
    errors.push({ field: 'category_id', code: 'category_not_in_group' });
  }
  const splitCode = splitErrorCode(fields.amount, fields.split, memberIdsOf(group));
  if (splitCode !== null) errors.push({ field: 'split', code: splitCode });
  // With no Default Account, Untracked money pays. But the sender can't name it.
  if (accountId !== undefined && account.isUntracked) {
    errors.push({ field: 'account_id', code: 'account_is_untracked' });
  }
  const payer = group.members.find(({ id }) => id === payerMemberId);
  if (payer === undefined) {
    throw new ValidationFailed([
      { field: 'payer_member_id', code: 'member_not_in_group' },
      ...errors,
    ]);
  }
  refuseInvalid(errors);
  if (account.isClosed) throw new AccountClosed();
  return { group, category, recordedBy, payer, account };
}

/** The Shares of an Expense that `checkExpense` has checked. */
export function sharesOf(
  { amount, split }: ExpenseFields,
  { group }: CheckedExpense,
  random: Random,
): Share[] {
  return computeShares({ amount, split, groupMemberIds: memberIdsOf(group), random });
}

function memberIdsOf({ members }: SenderGroup): Id[] {
  return members.map(({ id }) => id);
}

/**
 * The Account on the sender's side: the one they name, else their Default Account, else Untracked
 * money (ADR 0012).
 */
function sendersSide(sender: Sender, accountId: Id | undefined): SenderAccount {
  const wanted = accountId ?? sender.defaultAccountId;
  if (wanted !== null) return ownAccount(sender, wanted);
  const untrackedMoney = sender.accounts.find(({ isUntracked }) => isUntracked);
  if (untrackedMoney === undefined) throw new Error('The sender has no Untracked money.');
  return untrackedMoney;
}

/**
 * An Expense at revision 1 that the sender paid and has the only Share of: the amount on their
 * Category total, and its opposite on the Account it left (ADR 0004). `checkExpense` has checked
 * the fields.
 *
 * One from before an Account's opening gets no correction Posting yet (ADR 0012). Ticket #44
 * adds it.
 */
export function newExpense(
  fields: ExpenseFields,
  { group, category, recordedBy }: CheckedExpense,
  {
    categoryTotalLedgerAccountId,
    paidFromLedgerAccountId,
    timeZone,
    now,
  }: {
    categoryTotalLedgerAccountId: Id;
    paidFromLedgerAccountId: Id;
    timeZone: string;
    now: Date;
  },
  newId: () => Id,
): Transaction {
  return {
    id: newId(),
    kind: 'expense',
    groupId: group.id,
    recordedByMemberId: recordedBy.id,
    recordedAt: now,
    revision: {
      ...firstRevision(fields, { timeZone, now }),
      authorMemberId: recordedBy.id,
      categoryId: category.id,
      merchant: fields.merchant,
      split: fields.split,
      postings: bothSides(
        {
          to: categoryTotalLedgerAccountId,
          from: paidFromLedgerAccountId,
          amount: fields.amount,
        },
        newId,
      ),
    },
  };
}
