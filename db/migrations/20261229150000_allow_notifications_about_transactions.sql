-- migrate:up

-- The Parties of a new Transaction hear about it. `untracked_money_added` goes to a User whose
-- Untracked money it moved, and `transaction_recorded` to the others.
--
-- Version 1.2.0 still runs on this. It writes only the older types, and a pull hands out every
-- type as it is stored. kitty_app needs no new grant, because its INSERT covers the whole table.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'transaction_recorded', 'untracked_money_added', 'member_joined', 'group_renamed',
      'chat_linked', 'chat_unlinked'
    )
  );

-- migrate:down

-- Fails, and changes nothing, once one of the two types is stored, because no other type fits its
-- data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN ('member_joined', 'group_renamed', 'chat_linked', 'chat_unlinked')
  );
