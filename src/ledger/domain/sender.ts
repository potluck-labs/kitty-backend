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
}
