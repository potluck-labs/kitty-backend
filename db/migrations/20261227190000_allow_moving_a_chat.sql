-- migrate:up

-- A Channel can give a chat a new id, as Telegram does when a group becomes a supergroup. The link
-- then gets the new id, and so does every Notification to the chat that isn't acked.
GRANT UPDATE (chat_id) ON chat_links TO kitty_app;
GRANT UPDATE (recipient_external_id) ON notifications TO kitty_app;

-- migrate:down

-- Nothing is lost: a chat that moved keeps its new id.
REVOKE UPDATE (recipient_external_id) ON notifications FROM kitty_app;
REVOKE UPDATE (chat_id) ON chat_links FROM kitty_app;
