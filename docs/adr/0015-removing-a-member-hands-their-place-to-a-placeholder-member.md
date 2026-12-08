# Removing a Member hands their place to a Placeholder Member, and only the Group owner removes

A Group needs a way out for three people: a Member who wants to leave, a Member who has vanished and still owes money, and a User who joined through a wrong Claim, which has no undo (ADR 0011). Each case must keep every other Member's balances correct. So leaving and removal are two different acts.

- **Leaving** is blocked while the leaver has a nonzero Shared balance or Loan balance with any Member, Placeholder Members included. The bot lists the balances and points to `/settle`. A Settlement with a Former Member is never allowed, so under the block, leaving never leaves an open balance behind. Erasure stays the exit that is never blocked (ADR 0009). A Former Member who rejoins with the Invite code gets their old Member back.
- **Removal** hands the removed User's place in this one Group to a new Placeholder Member with the same name. It is Erasure scoped to one Group, and the reverse of a Claim. All the removed User's Postings in this Group move to the placeholder's Book, and their payments move to the placeholder's Untracked money, as in ADR 0009. Removal works whatever the balances are, so a vanished debtor's balances stay in the Group and others can settle them. A wrong Claim is fixed the same way: the claimed Member becomes a placeholder again and can be claimed by the right person. Removal rotates the Group's Invite code, so the removed person can't rejoin with a link they already have.
- **The Group owner** is the one User Member of a Group who may remove other User Members and hand the role on. It starts as the User who made the Group. When the Group owner leaves or is erased, the role passes to the remaining User Member who joined first. A Placeholder Member is never Group owner. Everything else stays open to any Member: removing a Placeholder Member with no Postings, renames, rotating the Invite code, issuing Claim codes, and linking or unlinking a chat.
- **When the last User leaves**, the Group ends. Kitty deletes its Placeholder Members and their Books, cancels its Invite code and open Claim codes, and removes its chat link. No User's balance changes, because the leave block means all those balances are zero. The Transactions and Categories that a Former Member's Book still has Postings on stay, and nobody can see or join the ended Group.
- **Erasure of a User who already left a Group** turns their old Member there into a former Placeholder Member named "Former member N", and their Postings in that Group move to its Book. It is not a current Member, so nobody can name it, claim it, or settle with it.

Decided in [Leaving a Group, removing a Member, and the Invite code lifecycle](https://github.com/potluck-labs/kitty/issues/42).

## What this changes in earlier ADRs

ADRs 0009 and 0011 stay unedited. This ADR changes them as follows.

- ADR 0009 covered only Groups the erased User is still in. Erasure now also hands their Postings in Groups they left to a former Placeholder Member. The Group owner role passes on when the Group owner is erased.
- ADR 0011 left a wrong Claim to "the rules for removing a Member". Those rules are removal by handover, above. A Claim code also stops working after 7 days, and a newer Claim code for the same Placeholder Member cancels the older one. Removing or claiming the Placeholder Member cancels any open code.
- ADR 0004 makes Postings append-only, with Erasure (ADR 0009) and Claim (ADR 0011) as exceptions. Removal is the third exception. The removed User's Account balances change, because their Postings in this Group leave their Accounts.

## Considered Options

- Removal as a forced leave. Leaving keeps the Member's Book in place, so a vanished debtor's balances would stay with a Member no one can settle with, and a wrong Claim would stay wrong.
- Leaving with only a warning about open balances. The leaver's debts would stay in the Group with no one able to settle them.
- Settlements with Former Members. A Former Member has no rights in the Group, so they couldn't record or confirm their own side.
- Any Member may remove any Member. One Member could remove everyone they owe money to.
- A vote among Members to remove someone. It needs a voting state and a timeout for Members who never answer.

## Consequences

- A Group owner who stops using Kitty blocks removals until inactivity Erasure runs after 24 months. We accept this risk for the MVP.
- Kitty can't remove a leaver or a removed User from a linked Telegram chat, because the bot is never an admin (ADR 0008). Their commands there get the "not a Member" problem.
- The retention rule for placeholder Books changes from "until their Group is deleted" to: placeholder Books are deleted when the last User leaves or is erased. The privacy documents must use the new rule.
- An edit or delete of a Transaction that has a Former Member as a Party is allowed only if that Former Member's Postings stay exactly the same.
