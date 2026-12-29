import type { Id } from '../../shared/ids.js';

/**
 * The User who records a Transaction, as the users module's front desk describes them. A domain
 * file can't import that front desk (ADR 0007), so this says what the rules here need of it.
 */
export interface Sender {
  /** An IANA time zone name. */
  readonly timeZone: string;
  /** `null` until they add an Account. It is never closed or Untracked money. */
  readonly defaultAccountId: Id | null;
  /** Open and Closed. A deleted one is not in here. */
  readonly accounts: readonly SenderAccount[];
}

export interface SenderAccount {
  readonly id: Id;
  readonly name: string;
  readonly isUntracked: boolean;
  readonly isClosed: boolean;
  /** When it opened, or `null` for Untracked money, which has no opening. */
  readonly openedAt: Date | null;
}

/**
 * A Group where the sender is a current Member, as the groups module's front desk describes it.
 */
export interface SenderGroup {
  readonly id: Id;
  readonly name: string;
  /** The current ones. */
  readonly members: readonly GroupMember[];
}

export interface GroupMember {
  readonly id: Id;
  /** `null` for a Placeholder Member, who has no User. */
  readonly userId: Id | null;
  readonly name: string;
}

/** The current Member with this id, whom a rule has already found in the Group. */
export function memberOf({ members }: SenderGroup, memberId: Id): GroupMember {
  const member = members.find(({ id }) => id === memberId);
  if (member === undefined) throw new Error('The Group has no such Member.');
  return member;
}
