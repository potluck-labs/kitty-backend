-- migrate:up

-- A Member can unlink a chat, and the link goes when someone removes the bot from the chat. The
-- row is deleted, so the Group and the chat can each be linked again.
GRANT DELETE ON chat_links TO kitty_app;

ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN ('member_joined', 'group_renamed', 'chat_linked', 'chat_unlinked')
  );

-- migrate:down

-- Fails, and changes nothing, once a `chat_unlinked` is stored: no other type fits its data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN ('member_joined', 'group_renamed', 'chat_linked')
  );

REVOKE DELETE ON chat_links FROM kitty_app;
