-- migrate:up

-- A Transfer or an Income has no Group, so no Member recorded it (local ADR 0009). Every other
-- kind has both. The User it belongs to is reached through its Postings, their Ledger accounts,
-- and the Book (local ADR 0006), so no column here names them.
ALTER TABLE transactions
  ALTER COLUMN group_id DROP NOT NULL,
  ALTER COLUMN recorded_by_member_id DROP NOT NULL,
  -- A check on the row rather than a trigger (local ADR 0003).
  ADD CONSTRAINT transactions_no_group_only_on_transfers_and_income CHECK (
    (group_id IS NULL) = (kind IN ('transfer', 'income'))
    AND (recorded_by_member_id IS NULL) = (kind IN ('transfer', 'income'))
  );

-- Null for a revision of a Transaction with no Group.
-- Domain rule, not checked here: the author is null exactly when the Transaction has no Group. A
-- revision's row doesn't know its Transaction's Group, so the database could check it only with a
-- trigger or with a column that repeats the fact on both tables.
ALTER TABLE transaction_revisions ALTER COLUMN author_member_id DROP NOT NULL;

-- migrate:down

-- Fails, and changes nothing, once a Transaction with no Group is stored: no Group or Member
-- could be filled in for it.
ALTER TABLE transaction_revisions ALTER COLUMN author_member_id SET NOT NULL;

ALTER TABLE transactions
  DROP CONSTRAINT transactions_no_group_only_on_transfers_and_income,
  ALTER COLUMN recorded_by_member_id SET NOT NULL,
  ALTER COLUMN group_id SET NOT NULL;
