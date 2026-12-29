import type { Id } from '../../shared/ids.js';
import { bookOwnerOf } from './book.js';
import type { MovedMoney } from './recorded-transaction.js';
import type { GroupMember, OwnAccount, Sender } from './sender.js';
import { unnamedSide } from './transaction.js';

/**
 * Which Account the money leaves or enters on one side. The domain can't look up another User's
 * Account, so this only says how to find it, and `accountOnSide` does that.
 */
export type SideAccount =
  | { readonly kind: 'own'; readonly account: OwnAccount }
  /** The one that the current revision has on this side, whoever it belongs to. */
  | { readonly kind: 'kept'; readonly accountId: Id }
  /** The Untracked money of the Member on this side. */
  | { readonly kind: 'untracked' };

/** What the sender brings to a side that is their own. */
export interface OwnSide {
  readonly sender: Sender;
  /** Their Member in the Group. */
  readonly ownMember: GroupMember;
  /** The Account they name, or undefined. They may name it only for a side of their own. */
  readonly named: OwnAccount | undefined;
}

/**
 * Finds the Account for one side of the money. Call it for each side alone:
 *
 * - The sender's own side goes on the Account they name.
 * - Else a side with the same person as before stays as it was, also on a Closed Account.
 * - Else it follows the rule for recording: the sender's Default Account, or Untracked money when
 *   they have none, and the Untracked money of anyone else (ADR 0012).
 *
 * @param before The money on the same side of the current revision. Undefined on a new Transaction.
 */
export function sideAccount(
  member: GroupMember,
  { sender, ownMember, named }: OwnSide,
  before: MovedMoney | undefined,
): SideAccount {
  const isOwn = member.id === ownMember.id;
  if (isOwn && named !== undefined) return { kind: 'own', account: named };
  if (before !== undefined && !isNewOnSide(member, before)) {
    return { kind: 'kept', accountId: before.accountId };
  }
  return isOwn ? { kind: 'own', account: unnamedSide(sender) } : { kind: 'untracked' };
}

/** Whether this side of the money was someone else's before the edit. */
export function isNewOnSide(member: GroupMember, { ownerId }: MovedMoney): boolean {
  return bookOwnerOf(member).id !== ownerId;
}
