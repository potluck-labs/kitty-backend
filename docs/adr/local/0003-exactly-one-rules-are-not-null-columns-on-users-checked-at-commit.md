# "Exactly one" rules are NOT NULL columns on users, checked at commit

Every User has exactly one Personal Group and exactly one Untracked money, and a Default Account that is never Untracked money. A unique index only gives "at most one", and the backend would have to keep "at least one" alone. So `users` has `personal_group_id` and `untracked_money_id`, both NOT NULL, each with a foreign key on the pair of that id and the User's id. The key for the Personal Group points at `groups (id, personal_user_id)`, and the key for Untracked money at `accounts (id, user_id)`, so the row named must be this User's own. These two keys are `DEFERRABLE INITIALLY DEFERRED`, so sign-up writes the User first and the rows it names afterwards, and Postgres checks them at commit. `default_account_id` is nullable, has the same kind of key to `accounts (id, user_id)`, and a check that it is not `untracked_money_id`. The Group owner uses the same pattern: `groups (id, owner_user_id)` points at `members (group_id, user_id)`, so the Group owner is a User Member of that Group.

A Placeholder Member uses it too. `members` has an `untracked_money_id`, which a check requires on a Placeholder Member and refuses on a User Member, whose User names it already. Its key points at `accounts (id, placeholder_member_id)`. So an Account has two owner columns, `user_id` and `placeholder_member_id`, and a check that exactly one of the two is set. A Placeholder Member has only one Account, because `placeholder_member_id` is unique. An Account with a `placeholder_member_id` has no `user_id`, so no query for a User's Accounts finds it.

An Account has no flag that says it is Untracked money. It is Untracked money when the `untracked_money_id` of its User or its Placeholder Member names it.

## Considered Options

- An `is_untracked` flag on `accounts` with a partial unique index. It gives "at most one" only, and a foreign key can't name a flag without an extra constant column on `users`.
- A deferred constraint trigger that counts rows at commit. It enforces the same rule in code that is harder to read and to test.
- Leaving "at least one" to the sign-up use case. A bug or a later Erasure could leave a User with none, and nothing would fail.

## Consequences

- Any code that writes these rows must do it inside one transaction, which the unit of work from ADR 0007 already gives.
- Reading whether a User's Account is Untracked money needs the User's row. A Placeholder Member's only Account always is.
- The groups module writes the Placeholder Member first, and the users module writes the Account after it, in one transaction.
- The user repository saves a Placeholder Member's Untracked money, although no User has that Account. It is an exception to the rule of ADR 0007 that each repository saves one aggregate root whole. The users module owns `accounts`, so only it may write the row, and the row has no rules of its own that would need an aggregate.
- Nothing in the database stops the `placeholder_member_id` of an Account or a Book (local ADR 0006) from naming a User Member. A key that did would refuse a Claim while such a row still names the Member, because a Claim makes that same Member a User Member (ADR 0011). The backend only writes an Account's for a Placeholder Member it has just added.
- A database rule can't stop a User's Untracked money from being closed or deleted, because the row of a User's Account doesn't know whether it is Untracked money. The backend refuses that with `untracked_money_restricted`.
