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
import { type MovedMoney, readExpense, type RecordedTransaction } from './recorded-transaction.js';
import { type GroupMember, memberOf, type SeenGroup, type Sender } from './sender.js';
import { type SideAccount, sideAccount } from './side.js';
import { computeShares, isSameSplit, type Share, type Split, splitErrorCode } from './split.js';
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
  /** The sender's own Account. When it is undefined, `sideAccount` says where the money leaves. */
  readonly accountId: Id | undefined;
  readonly split: Split;
  /** The Merchant, as typed. */
  readonly merchant: string | null;
}

/** What `checkExpense` found: who sends the Expense, and whom and what it names. */
export interface CheckedExpense {
  readonly group: SeenGroup;
  readonly category: Category;
  /** The sender's own Member in the Group. */
  readonly ownMember: GroupMember;
  readonly payer: GroupMember;
  readonly paidFrom: SideAccount;
}

/**
 * Checks every rule on an Expense, and gives what it found. Throws a named error for a Group, a
 * Category, or an Account that the sender can't see, for fields that break a rule, and for a
 * Closed Account, in this order.
 *
 * @param seen Its Category is the one with the id that the Expense names, whichever Group it
 *   belongs to.
 * @param paidBefore On an edit, the money that left on the current revision.
 */
export function checkExpense(
  { groupId, payerMemberId, accountId, ...fields }: ExpenseFields,
  sender: Sender,
  seen: Seen & { readonly category: Category | undefined },
  now: Date,
  paidBefore?: MovedMoney,
): CheckedExpense {
  const { group, ownMember } = ownGroup(seen, groupId);
  const { category } = seen;
  if (category === undefined || !seen.groups.some(({ id }) => id === category.groupId)) {
    throw new NotFound();
  }
  // One the sender doesn't have is not found, also when they have no side to use it on.
  const named = accountId === undefined ? undefined : ownAccount(sender, accountId);

  const errors = fieldErrors(fields, now);
  if (category.groupId !== group.id) {
    errors.push({ field: 'category_id', code: 'category_not_in_group' });
  }
  const splitCode = splitErrorCode(fields.amount, fields.split, memberIdsOf(group));
  if (splitCode !== null) errors.push({ field: 'split', code: splitCode });
  if (named !== undefined && payerMemberId !== ownMember.id) {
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
  // The Default Account is never closed, and one that stays as it was may be.
  if (named?.isClosed) throw new AccountClosed();
  const paidFrom = sideAccount(payer, { sender, ownMember, named }, paidBefore);
  return { group, category, ownMember, payer, paidFrom };
}

/** The Shares of an Expense that `checkExpense` has checked. */
export function sharesOf(
  { amount, split }: ExpenseFields,
  { group }: CheckedExpense,
  random: Random,
): Share[] {
  return computeShares({ amount, split, groupMemberIds: memberIdsOf(group), random });
}

/**
 * The Shares of an edited Expense that `checkExpense` has checked. With the same amount and the same
 * Split as on the current revision, each stays as it was, so the leftover cent doesn't move.
 */
export function sharesAfterEdit(
  current: RecordedTransaction,
  fields: ExpenseFields,
  checked: CheckedExpense,
  random: Random,
): Share[] {
  const { paid, split, shares } = readExpense(current, checked.group);
  return fields.amount === paid.amount && isSameSplit(fields.split, split)
    ? shares.map(({ member, amount }) => ({ memberId: member.id, amount }))
    : sharesOf(fields, checked, random);
}

function memberIdsOf({ members }: SeenGroup): Id[] {
  return members.map(({ id }) => id);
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
 * @param paidFrom The Payer's Account, which `accountOnSide` found.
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
  { group, category, ownMember }: CheckedExpense,
  recorded: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Transaction {
  return newTransaction(
    {
      kind: 'expense',
      groupId: group.id,
      recordedByMemberId: ownMember.id,
      categoryId: category.id,
      merchant: fields.merchant,
      split: fields.split,
    },
    fields,
    recorded,
    newId,
  );
}
