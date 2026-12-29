import type { Id } from '../../shared/ids.js';
import { type BalanceKind, type BookOwner, bookOwnerOf } from './book.js';
import type { LedgerSide } from './posting.js';
import type { GroupMember } from './sender.js';

/**
 * A Posting that says whose Book it goes into and what its Ledger account holds. That Book and
 * that Ledger account may not exist yet. `placePostings` finds or makes them.
 */
export interface PlannedPosting {
  readonly owner: BookOwner;
  readonly on: PlannedLedgerAccount;
  readonly amount: number;
}

/** What a Ledger account holds, which with its Book names exactly one. */
export type PlannedLedgerAccount =
  | { readonly kind: 'account'; readonly account: AccountToPostOn }
  | { readonly kind: 'category'; readonly categoryId: Id }
  | { readonly kind: 'income' }
  | { readonly kind: BalanceKind; readonly otherMemberId: Id };

/** What a Posting needs to know of the Account it goes on. */
export interface AccountToPostOn {
  readonly id: Id;
  readonly isUntracked: boolean;
  /** When it opened, or `null` for Untracked money, which has no opening. */
  readonly openedAt: Date | null;
}

/**
 * The Untracked money with this id. The money of anyone but the sender moves there, unless an edit
 * leaves it on the Account it was on (ADR 0012).
 */
export function untrackedMoney(id: Id): AccountToPostOn {
  return { id, isUntracked: true, openedAt: null };
}

/** A planned Posting with its Ledger account. */
export interface PlacedPosting extends LedgerSide {
  readonly amount: number;
  /** The one in the same Book, on the other side of its correction if it needs one (ADR 0012). */
  readonly correctionLedgerAccountId: Id;
}

/**
 * What one Member comes to owe another: the amount in the Book of the one it is owed to, and its
 * opposite in the Book of the one who owes it. So the two Books always mirror each other.
 */
export function balancePostings(
  balance: BalanceKind,
  { owedTo, owedBy, amount }: { owedTo: GroupMember; owedBy: GroupMember; amount: number },
): PlannedPosting[] {
  return [
    {
      owner: bookOwnerOf(owedTo),
      on: { kind: balance, otherMemberId: owedBy.id },
      amount,
    },
    {
      owner: bookOwnerOf(owedBy),
      on: { kind: balance, otherMemberId: owedTo.id },
      amount: 0 - amount,
    },
  ];
}
