-- migrate:up

-- Whether the Posting cancels one of the revision before it. An edit adds these next to its new
-- ones (ADR 0004), and only the new ones say what the Transaction is from then on (local ADR 0014).
-- No Transaction has a second revision before this, so `false` is true of every row there is.
--
-- Version 1.2.0 still runs on this: it never names the column, so its rows get the default, and it
-- never writes a second revision. kitty_app needs no new grant. Its INSERT covers all of `postings`,
-- and it still can't update or delete a Posting. An edit locks the Transaction's row, which its
-- UPDATE on `transactions.deleted_at` allows.
ALTER TABLE postings
  ADD COLUMN is_cancelling boolean NOT NULL DEFAULT false,
  -- Revision 1 has none before it to cancel. An opening keeps no mark, because its Postings only
  -- ever count as a sum.
  ADD CONSTRAINT postings_cancelling_only_after_the_first_revision
    CHECK (NOT is_cancelling OR (transaction_id IS NOT NULL AND revision_number > 1));

-- migrate:down

-- Forgets which Postings cancel another. The Postings themselves stay, so every balance does too.
ALTER TABLE postings
  DROP CONSTRAINT postings_cancelling_only_after_the_first_revision,
  DROP COLUMN is_cancelling;
