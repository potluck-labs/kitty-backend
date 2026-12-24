-- migrate:up

-- Every new Account gets an opening balance, even one of 0 (ADR 0012), so a Posting on an Account
-- opening may be 0. A Posting on a Transaction still may not, because it would move no money
-- (local ADR 0007).
ALTER TABLE postings
  DROP CONSTRAINT postings_amount_check,
  ADD CONSTRAINT postings_zero_only_on_an_opening
    CHECK (amount <> 0 OR account_opening_id IS NOT NULL);

-- migrate:down
