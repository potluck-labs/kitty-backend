import type { Id } from '../../shared/ids.js';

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
