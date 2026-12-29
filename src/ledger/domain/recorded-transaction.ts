import type { Id } from '../../shared/ids.js';
import { bookOwnerOf } from './book.js';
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
  const payer = group.members.find((member) => bookOwnerOf(member).id === paid.ownerId);
  if (payer === undefined) throw new Error('The Payer is not in the Group.');
  return {
    recordedBy: memberOf(group, recordedByMemberId),
    payer,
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

/** The Postings that say what the Transaction moved (local ADR 0011). */
function withoutCorrections(postings: readonly RecordedPosting[]): RecordedPosting[] {
  return postings.filter(({ isCorrection }) => !isCorrection);
}

/**
 * Whether this User may read a Transaction that has no Group. Only its owner may, who is its only
 * Party (local ADR 0009). For one with a Group, `ownGroup` decides.
 */
export function mayReadWithNoGroup({ partyIds }: RecordedTransaction, userId: Id): boolean {
  return partyIds.has(userId);
}

/**
 * Whether this User may edit or delete the Transaction: the Member who recorded revision 1, or a
 * Party of any revision. The caller has checked that they may read it.
 *
 * @param ownMemberId Their Member in its Group, or `null` when it has no Group.
 */
export function mayChange(
  { recordedByMemberId, partyIds }: RecordedTransaction,
  { userId, ownMemberId }: { userId: Id; ownMemberId: Id | null },
): boolean {
  const recordedIt = ownMemberId !== null && ownMemberId === recordedByMemberId;
  return recordedIt || partyIds.has(userId);
}
