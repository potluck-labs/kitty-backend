import type { UsersFrontDesk } from '../../users/application/front-desk.js';
import { type AccountToPostOn, untrackedMoney } from '../domain/planned-posting.js';
import type { GroupMember } from '../domain/sender.js';

/**
 * This Member's Untracked money, where their side goes when someone else records it (ADR 0012). It
 * holds no lock on them, because Untracked money never closes and is never deleted.
 */
export async function untrackedMoneyOf(
  users: UsersFrontDesk,
  member: GroupMember,
): Promise<AccountToPostOn> {
  return untrackedMoney(
    member.userId === null
      ? member.untrackedMoneyId
      : await users.untrackedMoneyIdOf(member.userId),
  );
}
