-- migrate:up

-- The others on a deleted Transaction hear about it.
--
-- A delete needs nothing else from the schema. `deleted_at` has been on `transactions` from the
-- start, with the UPDATE that lets kitty_app set it. The revision that cancels the last one goes in
-- with the INSERT it has on `transaction_revisions` and `postings`, and `is_cancelling` marks its
-- Postings.
--
-- Version 1.2.0 still runs on this. It writes only the older types, and a pull hands out every
-- type as it is stored. It has no route that reads a Transaction, so it never sees a deleted one.
-- Its Account balances sum every Posting, so they are right after a delete too.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'transaction_recorded', 'untracked_money_added', 'transaction_deleted', 'member_joined',
      'group_renamed', 'chat_linked', 'chat_unlinked'
    )
  );

-- migrate:down

-- Fails, and changes nothing, once a `transaction_deleted` is stored, because no other type fits its
-- data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'transaction_recorded', 'untracked_money_added', 'member_joined', 'group_renamed',
      'chat_linked', 'chat_unlinked'
    )
  );
