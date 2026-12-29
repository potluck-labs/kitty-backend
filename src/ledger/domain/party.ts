import type { Id } from '../../shared/ids.js';
import {
  currentPartyIds,
  moneyIn,
  moneyOut,
  type RecordedTransaction,
} from './recorded-transaction.js';
import type { SeenGroup } from './sender.js';

/** Money that went to someone's Untracked money, because they have to pick an Account for it. */
export interface UntrackedMovement {
  /** In cents, and always above zero. */
  readonly amount: number;
  /** Whether they paid the money or received it. */
  readonly direction: 'paid' | 'received';
}

/**
 * A Party of a Transaction with a User behind it, and what a Notification says about their part. A
 * Placeholder Member never gets one, so it is never one of these.
 */
export interface UserParty {
  readonly userId: Id;
  /** Their Share in cents, or `null` when they have none. */
  readonly share: number | null;
  /** What this Transaction moved on their Untracked money, or `null` when it moved nothing there. */
  readonly onUntrackedMoney: UntrackedMovement | null;
}

/**
 * Whether a Party who isn't the sender hears of a new Transaction. One whose Untracked money it
 * moved always does, because they must pick an Account. Any other Party doesn't when it was
 * recorded in the Group's linked chat, where everyone sees the receipt.
 */
export function hearsOfNew(
  { onUntrackedMoney }: UserParty,
  { isInLinkedChat }: { isInLinkedChat: boolean },
): boolean {
  return onUntrackedMoney !== null || !isInLinkedChat;
}

/**
 * The Users who are concerned by a change to this Transaction, each once: the Member who recorded
 * revision 1, and the Parties of its current revision. A Placeholder Member has no User, so it is
 * never one of them. The sender can be.
 *
 * @param group The Transaction's own.
 */
export function usersConcernedBy(transaction: RecordedTransaction, { members }: SeenGroup): Id[] {
  const partyIds = currentPartyIds(transaction);
  return members.flatMap(({ id, userId }) =>
    userId !== null && (id === transaction.recordedByMemberId || partyIds.has(userId))
      ? [userId]
      : [],
  );
}

/** A User who hears of an edit, unless they sent it. */
export interface ConcernedByEdit {
  readonly userId: Id;
  /**
   * Their part in the revision that the edit adds, when it puts them on a side of the money that
   * goes to their Untracked money. `null` for anyone else, also for a User who was on that side
   * before.
   */
  readonly newOnUntrackedMoney: UserParty | null;
}

/**
 * The Users who are concerned by an edit, each once: those of `usersConcernedBy` on the revision
 * before it, and the Parties of the one it adds. So a Member who is taken out of a Split is one of
 * them. The sender can be.
 *
 * @param before The Transaction before the edit.
 * @param group The Transaction's own.
 * @param parties The Parties of the revision that the edit adds.
 */
export function concernedByEdit(
  before: RecordedTransaction,
  group: SeenGroup,
  parties: readonly UserParty[],
): ConcernedByEdit[] {
  const userIds = new Set([
    ...usersConcernedBy(before, group),
    ...parties.map(({ userId }) => userId),
  ]);
  return [...userIds].map((userId) => ({
    userId,
    newOnUntrackedMoney:
      parties.find((party) => party.userId === userId && isNewOnUntrackedMoney(party, before)) ??
      null,
  }));
}

/** Whether the money goes to their Untracked money, on a side that was someone else's before. */
function isNewOnUntrackedMoney(
  { userId, onUntrackedMoney }: UserParty,
  before: RecordedTransaction,
): boolean {
  if (onUntrackedMoney === null) return false;
  const side = onUntrackedMoney.direction === 'paid' ? moneyOut(before) : moneyIn(before);
  return side.ownerId !== userId;
}
