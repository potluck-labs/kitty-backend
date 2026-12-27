-- migrate:up

-- An Account belongs to a User, or it is the Untracked money of a Placeholder Member, which has
-- no other Account. The second key is there for `members` to point at.
ALTER TABLE accounts
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN placeholder_member_id uuid REFERENCES members (id),
  ADD CONSTRAINT accounts_one_owner CHECK (num_nonnulls(user_id, placeholder_member_id) = 1),
  ADD CONSTRAINT accounts_one_per_placeholder_member UNIQUE (placeholder_member_id),
  ADD CONSTRAINT accounts_id_placeholder_member_id_key UNIQUE (id, placeholder_member_id);

-- A Member has a User, or it is a Placeholder Member and names its own Untracked money. A User
-- Member names none here, because `users` does. The key is checked at commit, so the Member is
-- written first and the Account after it (local ADR 0003).
ALTER TABLE members
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN untracked_money_id uuid,
  ADD CONSTRAINT members_user_or_placeholder CHECK (
    (user_id IS NULL) = (untracked_money_id IS NOT NULL)
  ),
  ADD CONSTRAINT members_untracked_money_fkey
    FOREIGN KEY (untracked_money_id, id) REFERENCES accounts (id, placeholder_member_id)
    DEFERRABLE INITIALLY DEFERRED;

-- A Book belongs to a User or to a Placeholder Member (local ADR 0006).
ALTER TABLE books
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN placeholder_member_id uuid REFERENCES members (id),
  ADD CONSTRAINT books_one_owner CHECK (num_nonnulls(user_id, placeholder_member_id) = 1),
  ADD CONSTRAINT books_one_per_placeholder_member UNIQUE (placeholder_member_id);

-- migrate:down

-- Fails, and changes nothing, once a Placeholder Member is stored, because it has no User.
-- Before that, no row uses the dropped columns, so nothing is lost.
ALTER TABLE books
  ALTER COLUMN user_id SET NOT NULL,
  DROP COLUMN placeholder_member_id;
ALTER TABLE members
  ALTER COLUMN user_id SET NOT NULL,
  DROP COLUMN untracked_money_id;
ALTER TABLE accounts
  ALTER COLUMN user_id SET NOT NULL,
  DROP COLUMN placeholder_member_id;
