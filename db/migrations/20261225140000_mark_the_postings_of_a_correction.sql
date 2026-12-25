-- migrate:up

-- Whether the Posting is half of a correction (ADR 0012). Without it, the Postings of a Transfer
-- that happened before both of its Accounts opened can't say which Account the money left (local
-- ADR 0011). No correction is stored before this, so `false` is true of every row there is.
ALTER TABLE postings
  ADD COLUMN is_correction boolean NOT NULL DEFAULT false,
  -- An opening balance is what a correction protects, so an opening never has one.
  ADD CONSTRAINT postings_correction_only_on_a_transaction
    CHECK (NOT is_correction OR transaction_id IS NOT NULL);

-- migrate:down

-- Forgets which Postings are half of a correction. The Postings themselves stay, so every balance
-- does too.
ALTER TABLE postings
  DROP CONSTRAINT postings_correction_only_on_a_transaction,
  DROP COLUMN is_correction;
