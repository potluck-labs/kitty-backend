import type { UsersFrontDesk } from '../../users/application/front-desk.js';
import type { CheckedLoanOrSettlement, Sides } from '../domain/loan-and-settlement.js';
import { type AccountToPostOn, untrackedMoney } from '../domain/planned-posting.js';
import type { GroupMember } from '../domain/sender.js';
import type { SideAccount } from '../domain/side.js';

/**
 * The Account that `sideAccount` chose for this Member's side, with its opening time, which decides
 * the corrections. It holds no lock on the Member, and it never checks whether a kept Account is
 * closed. An edit by someone else must not depend on an Account they can't see.
 */
export async function accountOnSide(
  users: UsersFrontDesk,
  member: GroupMember,
  side: SideAccount,
): Promise<AccountToPostOn> {
  if (side.kind === 'own') return side.account;
  // A Placeholder Member has no other Account to keep.
  if (side.kind === 'untracked' || member.userId === null) return untrackedMoneyOf(users, member);
  const account = (await users.accountsOf(member.userId)).find(({ id }) => id === side.accountId);
  // No one can delete an Account that has Postings.
  if (account === undefined) throw new Error('The Member has no such Account.');
  return account;
}

/** Both sides of a Loan or a Settlement, each with its Account from `accountOnSide`. */
export async function accountsOnSides(
  users: UsersFrontDesk,
  { from, to }: CheckedLoanOrSettlement,
): Promise<Sides> {
  return {
    from: { ...from, account: await accountOnSide(users, from.member, from.account) },
    to: { ...to, account: await accountOnSide(users, to.member, to.account) },
  };
}

/**
 * This Member's Untracked money, where their side goes when someone else records it (ADR 0012). It
 * never closes and is never deleted, so it needs no lock on them.
 */
async function untrackedMoneyOf(
  users: UsersFrontDesk,
  member: GroupMember,
): Promise<AccountToPostOn> {
  return untrackedMoney(
    member.userId === null
      ? member.untrackedMoneyId
      : await users.untrackedMoneyIdOf(member.userId),
  );
}
