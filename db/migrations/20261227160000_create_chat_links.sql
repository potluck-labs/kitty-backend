-- migrate:up

-- The Channel chats that Groups are linked to.
CREATE TABLE chat_links (
  group_id uuid NOT NULL REFERENCES groups (id),
  channel text NOT NULL CHECK (channel IN ('telegram')),
  -- The Channel's own id for the chat. The Channel can change it, so no other row may refer to it.
  chat_id text NOT NULL CHECK (chat_id <> ''),
  -- The chat's title when it was linked.
  title text NOT NULL,
  CONSTRAINT chat_links_one_chat_per_group PRIMARY KEY (group_id, channel),
  CONSTRAINT chat_links_one_group_per_chat UNIQUE (channel, chat_id)
);

GRANT SELECT, INSERT ON chat_links TO kitty_app;

-- migrate:down

-- Every link is lost, and no chat has a Group until it is linked again.
DROP TABLE chat_links;
