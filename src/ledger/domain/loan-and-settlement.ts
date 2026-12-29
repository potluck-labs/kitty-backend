import type { Id } from '../../shared/ids.js';
import { AccountClosed, NotPermitted } from '../../shared/refusals.js';
import { type BalanceKind, bookOwnerOf } from './book.js';
import type { UserParty } from './party.js';
import {
  type AccountToPostOn,
  balancePostings,
  type PlacedPosting,
  type PlannedPosting,
} from './planned-posting.js';
import {
  type GroupMember,
  memberOf,
  type OwnAccount,
  type SeenGroup,
  type Sender,
} from './sender.js';
import {
  fieldErrors,
  newTransaction,
  ownAccount,
  ownGroup,
  type RecordingTime,
  refuseInvalid,
  type Seen,
  type Transaction,
  type TransactionFields,
  unnamedSide,
} from './transaction.js';

/** The fields that a Loan and a Settlement share. */
interface BetweenMembersFields extends TransactionFields {
  readonly groupId: Id;
  /**
   * The sender's own Account for their side. Undefined for the Default Account, or for Untracked
   * money when the sender has none (ADR 0012).
   */
  readonly accountId: Id | undefined;
}

export interface LoanFields extends BetweenMembersFields {
  readonly kind: 'loan';
  /** The Member who gives the money. */
  readonly lenderMemberId: Id;
  /** The Member who gets it, and is expected to give it back. */
  readonly borrowerMemberId: Id;
}

export interface SettlementFields extends BetweenMembersFields {
  readonly kind: 'settlement';
  /** The Member who pays. */
  readonly payerMemberId: Id;
  /** The Member who gets the money. */
  readonly payeeMemberId: Id;
  /** The one balance it changes. */
  readonly balance: BalanceKind;
}

export type LoanOrSettlementFields = LoanFields | SettlementFields;

/** A Member that the request names, with the contract's name for the field that names them. */
interface NamedMember {
  readonly field: string;
  readonly memberId: Id;
}

/** The two Members by which way the money goes, and the balance it counts toward. */
interface Movement {
  readonly from: NamedMember;
  readonly to: NamedMember;
  readonly balance: BalanceKind;
}

/** What tells a Loan and a Settlement apart. Every rule below is the same for both. */
function movementOf(fields: LoanOrSettlementFields): Movement {
  switch (fields.kind) {
    case 'loan':
      return {
        from: { field: 'lender_member_id', memberId: fields.lenderMemberId },
        to: { field: 'borrower_member_id', memberId: fields.borrowerMemberId },
        balance: 'loan',
      };
    case 'settlement':
      return {
        from: { field: 'payer_member_id', memberId: fields.payerMemberId },
        to: { field: 'payee_member_id', memberId: fields.payeeMemberId },
        balance: fields.balance,
      };
  }
}

/** What `checkLoanOrSettlement` found: who records it, and whom and what it names. */
export interface CheckedLoanOrSettlement {
  readonly group: SeenGroup;
  /** The sender's own Member in the Group, who is on one side. */
  readonly recordedBy: GroupMember;
  /** The Member on the other side. */
  readonly other: GroupMember;
  /** Whether the money goes from the sender to the other Member, and not the other way. */
  readonly senderGives: boolean;
  /** The sender's Account on their side. */
  readonly account: OwnAccount;
}

/**
 * Checks every rule on a Loan or a Settlement, and gives what it found. Throws a named error for a
 * Group or an Account that the sender can't see, for fields that break a rule, for a sender who is
 * neither of the two Members, and for a Closed Account, in this order.
 */
export function checkLoanOrSettlement(
  fields: LoanOrSettlementFields,
  sender: Sender,
  seen: Seen,
  now: Date,
): CheckedLoanOrSettlement {
  const { from, to } = movementOf(fields);
  const { accountId } = fields;
  const { group, ownMember: recordedBy } = ownGroup(seen, fields.groupId);
  const named = accountId === undefined ? undefined : ownAccount(sender, accountId);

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
  // With no Default Account, their side is Untracked money. But the sender can't name it.
  if (named?.isUntracked) errors.push({ field: 'account_id', code: 'account_is_untracked' });
  refuseInvalid(errors);
  const senderGives = from.memberId === recordedBy.id;
  if (!senderGives && to.memberId !== recordedBy.id) throw new NotPermitted();
  if (named?.isClosed) throw new AccountClosed();
  return {
    group,
    recordedBy,
    other: memberOf(group, senderGives ? to.memberId : from.memberId),
    senderGives,
    account: named ?? unnamedSide(sender),
  };
}

/** One of the two Members, with the Account that the money leaves or enters. */
interface Side {
  readonly member: GroupMember;
  readonly account: AccountToPostOn;
}

/** The two sides by which way the money goes. */
function sidesOf(
  { recordedBy, other, senderGives, account }: CheckedLoanOrSettlement,
  othersMoney: AccountToPostOn,
): { from: Side; to: Side } {
  const [own, others] = [
    { member: recordedBy, account },
    { member: other, account: othersMoney },
  ];
  return senderGives ? { from: own, to: others } : { from: others, to: own };
}

/**
 * The Postings of a Loan or a Settlement (ADR 0004), which `checkLoanOrSettlement` has checked.
 *
 * - The amount leaves the Account of the Member who gives it, and enters that of the other.
 * - From then on, the Member who got it owes that much more to the one who gave it, or is owed that
 *   much less, on the one balance it counts toward.
 *
 * So each person's sum to zero in their own Book. None is on a Category total, because neither kind
 * is spending.
 *
 * @param othersMoney The other Member's Untracked money.
 */
export function loanOrSettlementPostings(
  fields: LoanOrSettlementFields,
  checked: CheckedLoanOrSettlement,
  othersMoney: AccountToPostOn,
): PlannedPosting[] {
  const { amount } = fields;
  const { from, to } = sidesOf(checked, othersMoney);
  return [
    {
      owner: bookOwnerOf(from.member),
      on: { kind: 'account', account: from.account },
      amount: 0 - amount,
    },
    { owner: bookOwnerOf(to.member), on: { kind: 'account', account: to.account }, amount },
    ...balancePostings(movementOf(fields).balance, {
      owedTo: from.member,
      owedBy: to.member,
      amount,
    }),
  ];
}

/**
 * The Users who are a Party of a Loan or a Settlement: the one or two on its sides. Neither has a
 * Share, because only an Expense has a Split.
 *
 * @param othersMoney As in `loanOrSettlementPostings`.
 */
export function loanOrSettlementParties(
  { amount }: LoanOrSettlementFields,
  checked: CheckedLoanOrSettlement,
  othersMoney: AccountToPostOn,
): UserParty[] {
  const { from, to } = sidesOf(checked, othersMoney);
  return [
    { ...from, direction: 'paid' as const },
    { ...to, direction: 'received' as const },
  ].flatMap(({ member: { userId }, account, direction }) =>
    userId === null
      ? []
      : [
          {
            userId,
            share: null,
            onUntrackedMoney: account.isUntracked ? { amount, direction } : null,
          },
        ],
  );
}

/** A Loan or a Settlement at revision 1, with the Postings `loanOrSettlementPostings` planned. */
export function newLoanOrSettlement(
  fields: LoanOrSettlementFields,
  { group, recordedBy }: CheckedLoanOrSettlement,
  recorded: { postings: readonly PlacedPosting[] } & RecordingTime,
  newId: () => Id,
): Transaction {
  return newTransaction(
    {
      kind: fields.kind,
      groupId: group.id,
      recordedByMemberId: recordedBy.id,
      categoryId: null,
      merchant: null,
      split: null,
    },
    fields,
    recorded,
    newId,
  );
}
