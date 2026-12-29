import type { Id } from '../../shared/ids.js';
import { RevisionConflict, TransactionDeleted } from '../../shared/refusals.js';
import { type BalanceKind, bookOwnerOf } from './book.js';
import { type GroupMember, memberOf, type SeenGroup } from './sender.js';
import { splitMemberIds, type Split } from './split.js';
import type { Revision, Transaction } from './transaction.js';

/**
 * A Transaction as it reads back, at its current revision. Its Postings say whose Book they are in
 * and what their Ledger accounts hold, because only that tells who paid, what for, and which
 * Accounts the money moved between (ADR 0004).
 */
export interface RecordedTransaction extends Omit<Transaction, 'revision'> {
  /**
   * Its Postings are the ones in force, with their corrections. Those that cancel the revision
   * before are left out, so nothing here can take one for a new one (local ADR 0014).
   */
  readonly revision: Omit<Revision, 'postings'> & { readonly postings: readonly RecordedPosting[] };
  /**
   * Who has a Posting on any revision, also an older one: the id of each User, or of a Placeholder
   * Member as a Member. A Transaction with no Group has only its owner here (local ADR 0009).
   */
  readonly partyIds: ReadonlySet<Id>;
  /** When it was deleted, or `null`. The rest is as it was before that (local ADR 0015). */
  readonly deletedAt: Date | null;
}

/** A Posting in force, with what its Ledger account holds. */
export interface RecordedPosting {
  readonly ledgerAccountId: Id;
  /** The User or the Placeholder Member whose Book it is in. */
  readonly ownerId: Id;
  /** `null` when its Ledger account isn't an Account's. */
  readonly accountId: Id | null;
  /** `null` when its Ledger account isn't a Category total. */
  readonly categoryId: Id | null;
  /** `null` when its Ledger account isn't a balance with another Member. */
  readonly balance: BalanceKind | null;
  /** In cents. */
  readonly amount: number;
  readonly isCorrection: boolean;
}

/** An Account that a Transaction moved money on. */
export interface MovedMoney {
  readonly ownerId: Id;
  readonly accountId: Id;
  /** In cents, and always above zero. It is the amount of the whole Transaction. */
  readonly amount: number;
}

/** Whose Account the money left, and how much. */
export function moneyOut(transaction: RecordedTransaction): MovedMoney {
  return movedMoney(transaction, ({ amount }) => amount < 0);
}

/** Whose Account the money entered, and how much. */
export function moneyIn(transaction: RecordedTransaction): MovedMoney {
  return movedMoney(transaction, ({ amount }) => amount > 0);
}

function movedMoney(
  { revision }: RecordedTransaction,
  isWanted: (posting: RecordedPosting) => boolean,
): MovedMoney {
  for (const posting of withoutCorrections(revision.postings)) {
    const { ownerId, accountId, amount } = posting;
    if (accountId !== null && isWanted(posting)) {
      return { ownerId, accountId, amount: Math.abs(amount) };
    }
  }
  throw new Error('The Transaction moved no money on that side.');
}

/** What an Expense says, but for the fields that every kind has. */
export interface ReadExpense {
  readonly recordedBy: GroupMember;
  readonly payer: GroupMember;
  readonly paid: MovedMoney;
  readonly categoryId: Id;
  readonly split: Split;
  /** In the order of the Split. A Member whose Share was zero has none. */
  readonly shares: readonly { readonly member: GroupMember; readonly amount: number }[];
}

/**
 * Reads an Expense of this Group back from its Postings.
 *
 * Everyone on it is a current Member, because nobody can leave a Group or be removed from one yet.
 */
export function readExpense(expense: RecordedTransaction, group: SeenGroup): ReadExpense {
  const { recordedByMemberId, revision } = expense;
  const { split } = revision;
  const onCategories = withoutCorrections(revision.postings).filter(
    ({ categoryId }) => categoryId !== null,
  );
  const categoryId = onCategories[0]?.categoryId;
  if (recordedByMemberId === null || split === null || categoryId == null) {
    throw new Error('The Transaction is not an Expense.');
  }
  const paid = moneyOut(expense);
  return {
    recordedBy: memberOf(group, recordedByMemberId),
    payer: memberWithBook(group, paid.ownerId),
    paid,
    categoryId,
    split,
    shares: splitMemberIds(split).flatMap((memberId) => {
      const member = memberOf(group, memberId);
      const share = onCategories.find(({ ownerId }) => ownerId === bookOwnerOf(member).id);
      return share === undefined ? [] : [{ member, amount: share.amount }];
    }),
  };
}

/** What a Loan or a Settlement says, but for the fields that every kind has. */
export interface ReadLoanOrSettlement {
  readonly recordedBy: GroupMember;
  /** The Member who gave the money: the lender, or who paid. */
  readonly from: GroupMember;
  readonly paid: MovedMoney;
  /** The Member who got it: the borrower, or the payee. */
  readonly to: GroupMember;
  readonly received: MovedMoney;
  /** The balance it changed. It is always `loan` on a Loan. */
  readonly balance: BalanceKind;
}

/**
 * Reads a Loan or a Settlement of this Group back from its Postings. Both its Members are current
 * ones, as `readExpense` says.
 */
export function readLoanOrSettlement(
  transaction: RecordedTransaction,
  group: SeenGroup,
): ReadLoanOrSettlement {
  const { recordedByMemberId, revision } = transaction;
  const balance = revision.postings.find((posting) => posting.balance !== null)?.balance;
  if (recordedByMemberId === null || balance == null) {
    throw new Error('The Transaction is not a Loan or a Settlement.');
  }
  const [paid, received] = [moneyOut(transaction), moneyIn(transaction)];
  return {
    recordedBy: memberOf(group, recordedByMemberId),
    from: memberWithBook(group, paid.ownerId),
    paid,
    to: memberWithBook(group, received.ownerId),
    received,
    balance,
  };
}

/** The current Member whose Book belongs to this User or Placeholder Member. */
function memberWithBook({ members }: SeenGroup, ownerId: Id): GroupMember {
  const member = members.find((candidate) => bookOwnerOf(candidate).id === ownerId);
  if (member === undefined) throw new Error('This Book belongs to nobody in the Group.');
  return member;
}

/** The Postings that say what the Transaction moved (local ADR 0011). */
function withoutCorrections(postings: readonly RecordedPosting[]): RecordedPosting[] {
  return postings.filter(({ isCorrection }) => !isCorrection);
}

/** Who has a Posting on the current revision, by the same ids as `partyIds`. */
export function currentPartyIds({ revision }: RecordedTransaction): ReadonlySet<Id> {
  return new Set(revision.postings.map(({ ownerId }) => ownerId));
}

/**
 * Whether this User may read a Transaction that has no Group. Only its owner may, who is its only
 * Party (local ADR 0009). For one with a Group, `ownGroup` decides.
 */
export function mayReadWithNoGroup({ partyIds }: RecordedTransaction, userId: Id): boolean {
  return partyIds.has(userId);
}

/**
 * Whether this User may edit or delete the Transaction. The caller has checked that they may read
 * it, so on one with a Group they are a current Member.
 *
 * - An Expense: the Member who recorded revision 1, or a Party of any revision.
 * - A Loan or a Settlement: only the Members on its two sides now, whoever recorded it.
 * - A Transfer or an Income: its owner.
 *
 * @param ownMemberId Their Member in its Group, or `null` when it has no Group.
 */
export function mayChange(
  transaction: RecordedTransaction,
  { userId, ownMemberId }: { userId: Id; ownMemberId: Id | null },
): boolean {
  const { kind, recordedByMemberId, partyIds } = transaction;
  switch (kind) {
    case 'expense':
      return ownMemberId === recordedByMemberId || partyIds.has(userId);
    case 'loan':
    case 'settlement':
      return currentPartyIds(transaction).has(userId);
    case 'income':
    case 'transfer':
      return partyIds.has(userId);
  }
}

/**
 * Refuses a change by a User who didn't see the Transaction as it is now (ADR 0007). Throws
 * `TransactionDeleted` when it is deleted, whatever revision they saw, and `RevisionConflict` when
 * they saw another revision than the current one.
 *
 * @param seenRevision The number of the revision they saw.
 */
export function checkIsCurrent(
  { deletedAt, revision }: RecordedTransaction,
  seenRevision: number,
): void {
  if (deletedAt !== null) throw new TransactionDeleted();
  if (seenRevision !== revision.number) throw new RevisionConflict(revision.number);
}
