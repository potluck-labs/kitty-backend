import type { UsersFrontDesk } from '../../users/application/front-desk.js';
import type { AccountToPostOn } from '../domain/planned-posting.js';
import type { GroupMember } from '../domain/sender.js';
import type { SideAccount } from '../domain/side.js';
import { untrackedMoneyOf } from './untracked-money-of.js';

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
