import type { Id } from '../../shared/ids.js';

/** Which balance a debt counts toward, by the contract's names. The two are never added together. */
export type BalanceKind = 'shared' | 'loan';

/** A Member, and who is behind it. Only a Placeholder Member has a `null` User. */
export interface BookHolder {
  readonly id: Id;
  readonly userId: Id | null;
}

/** What one Member of a Group owes another, in one of the two balances. */
export interface Debt {
  readonly kind: BalanceKind;
  readonly debtorId: Id;
  readonly creditorId: Id;
  /** In cents, and always above zero. */
  readonly amount: number;
}

/** What one balance in a User's own Book says. */
export interface OwnBalance {
  readonly kind: BalanceKind;
  /** The Member on the other side, who belongs to one Group. */
  readonly otherMemberId: Id;
  /** In cents, and never zero. Above zero, the other Member owes the User. */
  readonly amount: number;
}

/**
 * Reads who owes whom from the ledger's Postings. The same debt is in the Books of both Members.
 * Each method reads it from one of the two, and leaves out the pairs at zero.
 */
export interface Debts {
  /** What these Members of one Group owe each other, in any order. */
  among(members: readonly BookHolder[]): Promise<Debt[]>;
  /** The balances of a User with these other Members, of any Group, in any order. */
  ofUser(userId: Id, otherMemberIds: readonly Id[]): Promise<OwnBalance[]>;
}

export const DEBTS = Symbol('Debts');
