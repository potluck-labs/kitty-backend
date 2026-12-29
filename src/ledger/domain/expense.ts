import type { Id } from '../../shared/ids.js';
import type { Random } from '../../shared/random.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../shared/refusals.js';
import { bookOwnerOf } from './book.js';
import type { Category } from './category.js';
import type { UserParty } from './party.js';
import {
  type AccountToPostOn,
  balancePostings,
  type PlacedPosting,
  type PlannedPosting,
} from './planned-posting.js';
import {
  type GroupMember,
  memberOf,
  type Sender,
  type SenderAccount,
  type SenderGroup,
} from './sender.js';
import { computeShares, type Share, type Split, splitErrorCode } from './split.js';
import {
  fieldErrors,
  newTransaction,
  ownAccount,
  ownGroup,
  type RecordingTime,
  refuseInvalid,
  type Seen,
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
  /** The Account the sender paid from, or `null` when another Member paid. */
  readonly account: SenderAccount | null;
}

/**
 * Checks every rule on an Expense, and gives what it found. Throws a named error for a Group, a
 * Category, or an Account that the sender can't see, for fields that break a rule, and for a
 * Closed Account, in this order.
 *
 * @param seen Its Category is the one with the id that the Expense names, whichever Group it
 *   belongs to.
 */
export function checkExpense(
  { groupId, payerMemberId, accountId, ...fields }: ExpenseFields,
  sender: Sender,
  seen: Seen & { readonly category: Category | undefined },
  now: Date,
): CheckedExpense {
  const { group, ownMember: recordedBy } = ownGroup(seen, groupId);
  const { category } = seen;
  if (category === undefined || !seen.groups.some(({ id }) => id === category.groupId)) {
    throw new NotFound();
  }
  // One the sender doesn't have is not found, also when they have no side to use it on.
  const named = accountId === undefined ? undefined : ownAccount(sender, accountId);
  const account = payerMemberId === recordedBy.id ? (named ?? unnamedSide(sender)) : null;

  const errors = fieldErrors(fields, now);
  if (category.groupId !== group.id) {
    errors.push({ field: 'category_id', code: 'category_not_in_group' });
  }
  const splitCode = splitErrorCode(fields.amount, fields.split, memberIdsOf(group));
  if (splitCode !== null) errors.push({ field: 'split', code: splitCode });
  if (named !== undefined && account === null) {
    errors.push({ field: 'account_id', code: 'sender_has_no_side' });
  } else if (named?.isUntracked) {
    // With no Default Account, Untracked money pays. But the sender can't name it.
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
  if (account?.isClosed) throw new AccountClosed();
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
 * The Account on the sender's side when they name none: their Default Account, else Untracked
 * money (ADR 0012).
 */
function unnamedSide(sender: Sender): SenderAccount {
  if (sender.defaultAccountId !== null) return ownAccount(sender, sender.defaultAccountId);
  const untracked = sender.accounts.find(({ isUntracked }) => isUntracked);
  if (untracked === undefined) throw new Error('The sender has no Untracked money.');
  return untracked;
}

/**
 * The Postings of an Expense (ADR 0004). `checkExpense` has checked the fields, and `sharesOf` gave
 * the Shares.
 *
 * - The amount leaves the Payer's Account.
 * - Each Share goes on the Category total of the Member who has it.
 * - Each Share of another Member is what they owe the Payer from then on.
 *
 * So each person's sum to zero in their own Book.
 *
 * @param paidFrom The Payer's Account: the sender's own when they paid, else the Payer's Untracked
 *   money.
 */
export function expensePostings(
  { amount }: ExpenseFields,
  { group, category, payer }: CheckedExpense,
  shares: readonly Share[],
  paidFrom: AccountToPostOn,
): PlannedPosting[] {
  return [
    ...shares.flatMap((share): PlannedPosting[] => {
      const sharer = memberOf(group, share.memberId);
      return [
        {
          owner: bookOwnerOf(sharer),
          on: { kind: 'category', categoryId: category.id },
          amount: share.amount,
        },
        ...(sharer.id === payer.id
          ? []
          : balancePostings('shared', { owedTo: payer, owedBy: sharer, amount: share.amount })),
      ];
    }),
    { owner: bookOwnerOf(payer), on: { kind: 'account', account: paidFrom }, amount: 0 - amount },
  ];
}

/**
 * The Users who are a Party of an Expense: the Payer, and each Member with a Share.
 *
 * @param paidFrom The Payer's Account, as in `expensePostings`.
 */
export function expenseParties(
  { amount }: ExpenseFields,
  { group, payer }: CheckedExpense,
  shares: readonly Share[],
  paidFrom: AccountToPostOn,
): UserParty[] {
  const shareOf = new Map(shares.map(({ memberId, amount }) => [memberId, amount]));
  return group.members.flatMap(({ id, userId }) => {
    const share = shareOf.get(id) ?? null;
    const isPayer = id === payer.id;
    if (userId === null || (!isPayer && share === null)) return [];
    const onUntrackedMoney =
      isPayer && paidFrom.isUntracked ? { amount, direction: 'paid' as const } : null;
    return [{ userId, share, onUntrackedMoney }];
  });
}

/** An Expense at revision 1, with the Postings that `expensePostings` planned. */
export function newExpense(
  fields: ExpenseFields,
  { group, category, recordedBy }: CheckedExpense,
  recorded: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Transaction {
  return newTransaction(
    {
      kind: 'expense',
      groupId: group.id,
      recordedByMemberId: recordedBy.id,
      categoryId: category.id,
      merchant: fields.merchant,
      split: fields.split,
    },
    fields,
    recorded,
    newId,
  );
}
