import type { Id } from '../../shared/ids.js';

/** Who a Book belongs to: a User, or a Placeholder Member (local ADR 0006). */
export interface BookOwner {
  readonly kind: 'user' | 'placeholder_member';
  /** The User's id, or the Placeholder Member's id as a Member. */
  readonly id: Id;
}

/** One person's Book, with all the fixed Ledger accounts a Book has (local ADR 0006). */
export interface Book {
  readonly id: Id;
  readonly owner: BookOwner;
  /** The Ledger account on the other side of every opening balance. */
  readonly openingBalanceLedgerAccountId: Id;
  /** The Ledger account that Income comes from. */
  readonly incomeLedgerAccountId: Id;
  /** The Ledger account on the other side of every correction (ADR 0012). */
  readonly correctionLedgerAccountId: Id;
}

/** The Ledger account of a person's Untracked money, in their Book. */
export interface UntrackedMoneyLedgerAccount {
  readonly id: Id;
  readonly bookId: Id;
  /** The Account that is the person's Untracked money. */
  readonly accountId: Id;
}

/** The Ledger account of a person's Category total for one Category, in their Book. */
export interface CategoryLedgerAccount {
  readonly id: Id;
  readonly bookId: Id;
  readonly categoryId: Id;
}

/**
 * Which balance between two Members an amount counts toward, by the contract's names. The two are
 * never added together.
 *
 * The Postings on a Ledger account of either kind sum to that balance. Above zero means that the
 * other Member owes the person whose Book it is, and below zero that this person owes them.
 */
export type BalanceKind = 'shared' | 'loan';

/** Whether a Ledger account of this kind holds a balance between two Members. */
export function isBalanceKind(kind: string): kind is BalanceKind {
  return kind === 'shared' || kind === 'loan';
}

/**
 * The Ledger account of a person's Shared or Loan balance with one other Member, in their Book.
 * `BalanceKind` says what its sum means. A Member belongs to one Group, so what two people owe each
 * other stays apart for each Group.
 */
export interface BalanceLedgerAccount {
  readonly id: Id;
  readonly bookId: Id;
  readonly balance: BalanceKind;
  readonly otherMemberId: Id;
}

/** A new Book for this person. `newId` gives the Book and each Ledger account its id. */
export function newBook(owner: BookOwner, newId: () => Id): Book {
  return {
    id: newId(),
    owner,
    openingBalanceLedgerAccountId: newId(),
    incomeLedgerAccountId: newId(),
    correctionLedgerAccountId: newId(),
  };
}

/** The same as `newBook`, for a User. */
export function newUserBook(userId: Id, newId: () => Id): Book {
  return newBook({ kind: 'user', id: userId }, newId);
}

/** Who the Book of this Member belongs to: the User behind it, or else the Member itself. */
export function bookOwnerOf({ id, userId }: { id: Id; userId: Id | null }): BookOwner {
  return userId === null ? { kind: 'placeholder_member', id } : { kind: 'user', id: userId };
}
