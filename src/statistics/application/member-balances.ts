import type { BalanceKind } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';

// Passed on for the adapter, which may not import a front desk (ADR 0007).
export type { BalanceKind };

/** A Member, and who is behind it. Only a Placeholder Member has a `null` User. */
export interface BookHolder {
  readonly id: Id;
  readonly userId: Id | null;
}

/** What one Member of a Group owes another, in one of the two balances. */
export interface MemberBalance {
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
  /** In cents, and never zero. `BalanceKind` says what its sign means. */
  readonly amount: number;
}

/**
 * Reads who owes whom from the ledger's Postings. The same balance is in the Books of both Members,
 * with opposite signs. Each method reads it from one of the two, and leaves out the pairs at zero.
 */
export interface MemberBalances {
  /** What these Members of one Group owe each other, in any order. */
  among(members: readonly BookHolder[]): Promise<MemberBalance[]>;
  /** The balances of a User with these other Members, of any Group, in any order. */
  ofUser(userId: Id, otherMemberIds: readonly Id[]): Promise<OwnBalance[]>;
}

export const MEMBER_BALANCES = Symbol('MemberBalances');
