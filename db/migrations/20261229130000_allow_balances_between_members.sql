-- migrate:up

-- What one Member owes another (local ADR 0006). `shared`: the Shared balance of the person the
-- Book belongs to with one other Member. `loan`: their Loan balance with that Member. Above zero
-- means that the other Member owes them. The other one is a Member and not a User, because a Member
-- belongs to one Group, so what two people owe each other stays apart for each Group.
--
-- Version 1.2.0 still runs on this: the new column is null on every row it adds, and both checks
-- still take those rows. kitty_app needs no new grant. It has SELECT and INSERT on all of
-- `ledger_accounts`, and still can't update or delete a Posting.
ALTER TABLE ledger_accounts
  ADD COLUMN other_member_id uuid REFERENCES members (id),
  DROP CONSTRAINT ledger_accounts_kind_check,
  ADD CONSTRAINT ledger_accounts_kind_check CHECK (
    kind IN ('account', 'category', 'opening_balance', 'income', 'correction', 'shared', 'loan')
  ),
  DROP CONSTRAINT ledger_accounts_names_only_what_its_kind_needs,
  ADD CONSTRAINT ledger_accounts_names_only_what_its_kind_needs CHECK (
    (account_id IS NOT NULL) = (kind = 'account')
    AND (category_id IS NOT NULL) = (kind = 'category')
    AND (other_member_id IS NOT NULL) = (kind IN ('shared', 'loan'))
  ),
  -- Rows of the other kinds have a null here, and nulls are never equal, so they don't count.
  ADD CONSTRAINT ledger_accounts_one_per_other_member_and_kind
    UNIQUE (book_id, other_member_id, kind);

-- migrate:down

-- Fails, and changes nothing, once a `shared` or `loan` Ledger account is stored, because the older
-- checks have no kind for it. Before that, no row uses the dropped column, so nothing is lost.
ALTER TABLE ledger_accounts
  DROP CONSTRAINT ledger_accounts_one_per_other_member_and_kind,
  DROP CONSTRAINT ledger_accounts_names_only_what_its_kind_needs,
  ADD CONSTRAINT ledger_accounts_names_only_what_its_kind_needs CHECK (
    (account_id IS NOT NULL) = (kind = 'account')
    AND (category_id IS NOT NULL) = (kind = 'category')
  ),
  DROP CONSTRAINT ledger_accounts_kind_check,
  ADD CONSTRAINT ledger_accounts_kind_check CHECK (
    kind IN ('account', 'category', 'opening_balance', 'income', 'correction')
  ),
  DROP COLUMN other_member_id;
