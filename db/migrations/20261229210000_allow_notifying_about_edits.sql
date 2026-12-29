-- migrate:up

-- The others on an edited Transaction hear about it. An edit needs nothing else from the schema.
--
-- Version 1.2.0 still runs on this. It writes only the older types, and a pull hands out every
-- type as it is stored.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'transaction_recorded', 'untracked_money_added', 'transaction_edited', 'transaction_deleted',
      'member_joined', 'group_renamed', 'chat_linked', 'chat_unlinked'
    )
  );

-- migrate:down

-- Fails, and changes nothing, once a `transaction_edited` is stored, because no other type fits its
-- data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'transaction_recorded', 'untracked_money_added', 'transaction_deleted', 'member_joined',
      'group_renamed', 'chat_linked', 'chat_unlinked'
    )
  );
