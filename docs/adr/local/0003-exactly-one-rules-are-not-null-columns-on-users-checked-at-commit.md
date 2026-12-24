# "Exactly one" rules are NOT NULL columns on users, checked at commit

Every User has exactly one Personal Group and exactly one Untracked money, and a Default Account that is never Untracked money. A unique index only gives "at most one", and the backend would have to keep "at least one" alone. So `users` has `personal_group_id` and `untracked_money_id`, both NOT NULL, each with a foreign key on the pair of that id and the User's id. The key for the Personal Group points at `groups (id, personal_user_id)`, and the key for Untracked money at `accounts (id, user_id)`, so the row named must be this User's own. These two keys are `DEFERRABLE INITIALLY DEFERRED`, so sign-up writes the User first and the rows it names afterwards, and Postgres checks them at commit. `default_account_id` is nullable, has the same kind of key to `accounts (id, user_id)`, and a check that it is not `untracked_money_id`. The Group owner uses the same pattern: `groups (id, owner_user_id)` points at `members (group_id, user_id)`, so the Group owner is a User Member of that Group.

An Account has no flag that says it is Untracked money. It is Untracked money when its User's `untracked_money_id` names it.

## Considered Options

- An `is_untracked` flag on `accounts` with a partial unique index. It gives "at most one" only, and a foreign key can't name a flag without an extra constant column on `users`.
- A deferred constraint trigger that counts rows at commit. It enforces the same rule in code that is harder to read and to test.
- Leaving "at least one" to the sign-up use case. A bug or a later Erasure could leave a User with none, and nothing would fail.

## Consequences

- Any code that writes these rows must do it inside one transaction, which the unit of work from ADR 0007 already gives.
- Reading whether an Account is Untracked money needs the User's row.
- Placeholder Members get their own Untracked money later. The same pattern fits: a NOT NULL `untracked_money_id` on `members`.
- A database rule can't stop Untracked money from being closed or deleted, because the Account row doesn't know it is Untracked money. The backend refuses that with `untracked_money_restricted`.
