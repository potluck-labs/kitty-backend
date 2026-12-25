import type { Id } from '../../shared/ids.js';
import { AccountClosed, NotFound, NotPermitted } from '../../shared/refusals.js';
import type { Sender, SenderGroup } from './sender.js';
import { fieldErrors, ownAccount, refuseInvalid, type TransactionFields } from './transaction.js';

/** The fields that a Loan and a Settlement share. */
interface BetweenMembersFields extends TransactionFields {
  readonly groupId: Id;
  /** The sender's own Account for their side. Undefined when they name none. */
  readonly accountId: Id | undefined;
}

export interface LoanFields extends BetweenMembersFields {
  /** The Member who gives the money. */
  readonly lenderMemberId: Id;
  /** The Member who gets it, and is expected to give it back. */
  readonly borrowerMemberId: Id;
}

export interface SettlementFields extends BetweenMembersFields {
  /** The Member who pays. */
  readonly payerMemberId: Id;
  /** The Member who gets the money. */
  readonly payeeMemberId: Id;
}

/** A Member that the request names, with the contract's name for the field that names them. */
interface NamedMember {
  readonly field: string;
  readonly memberId: Id;
}

/** The sender's User id, and the Groups where they are a current Member. */
interface Seen {
  readonly userId: Id;
  readonly groups: readonly SenderGroup[];
}

/** Checks every rule on a Loan, as `checkBetweenMembers` says. */
export function checkLoan(
  { lenderMemberId, borrowerMemberId, ...fields }: LoanFields,
  sender: Sender,
  seen: Seen,
  now: Date,
): void {
  const from = { field: 'lender_member_id', memberId: lenderMemberId };
  const to = { field: 'borrower_member_id', memberId: borrowerMemberId };
  checkBetweenMembers({ from, to, ...fields }, sender, seen, now);
}

/** Checks every rule on a Settlement, as `checkBetweenMembers` says. */
export function checkSettlement(
  { payerMemberId, payeeMemberId, ...fields }: SettlementFields,
  sender: Sender,
  seen: Seen,
  now: Date,
): void {
  const from = { field: 'payer_member_id', memberId: payerMemberId };
  const to = { field: 'payee_member_id', memberId: payeeMemberId };
  checkBetweenMembers({ from, to, ...fields }, sender, seen, now);
}

/**
 * Throws a named error for a Group or an Account that the sender can't see, for fields that break a
 * rule, for a sender who is neither of the two Members, and for a Closed Account, in this order.
 */
function checkBetweenMembers(
  {
    from,
    to,
    groupId,
    accountId,
    ...fields
  }: BetweenMembersFields & { from: NamedMember; to: NamedMember },
  sender: Sender,
  seen: Seen,
  now: Date,
): void {
  const group = seen.groups.find(({ id }) => id === groupId);
  const sendersMember = group?.members.find(({ userId }) => userId === seen.userId);
  if (group === undefined || sendersMember === undefined) throw new NotFound();
  const account = accountId === undefined ? undefined : ownAccount(sender, accountId);

  const errors = fieldErrors(fields, now);
  const isInGroup = ({ memberId }: NamedMember) => group.members.some(({ id }) => id === memberId);
  if (!isInGroup(from)) errors.push({ field: from.field, code: 'member_not_in_group' });
  // The contract gives each field one error. A Member of another Group on both sides is the same
  // Member too, but neither side may be them, so that is what both fields say.
  if (!isInGroup(to)) {
    errors.push({ field: to.field, code: 'member_not_in_group' });
  } else if (to.memberId === from.memberId) {
    errors.push({ field: to.field, code: 'same_member' });
  }
  if (account?.isUntracked) errors.push({ field: 'account_id', code: 'account_is_untracked' });
  refuseInvalid(errors);
  if (![from.memberId, to.memberId].includes(sendersMember.id)) throw new NotPermitted();
  if (account?.isClosed) throw new AccountClosed();
}
