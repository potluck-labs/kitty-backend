-- migrate:up

-- The Link codes that Groups are linked to a chat with. An Invite code is in another table, so
-- neither kind is ever taken for the other.
CREATE TABLE link_codes (
  -- At least 128 random bits, so at least 22 characters. At most 32 fit a Channel's link.
  code text PRIMARY KEY CHECK (code ~ '^[A-Za-z0-9_-]{22,32}$'),
  group_id uuid NOT NULL REFERENCES groups (id),
  expires_at timestamptz NOT NULL,
  -- Set when the code links its Group to a chat. It works only once.
  used_at timestamptz,
  -- Set when a newer code for the Group takes its place.
  cancelled_at timestamptz,
  CONSTRAINT link_codes_not_used_and_cancelled CHECK (used_at IS NULL OR cancelled_at IS NULL)
);

-- An expired code counts too, until a newer one cancels it.
CREATE UNIQUE INDEX link_codes_one_open_per_group
  ON link_codes (group_id) WHERE used_at IS NULL AND cancelled_at IS NULL;

GRANT SELECT, INSERT, UPDATE (used_at, cancelled_at) ON link_codes TO kitty_app;

-- migrate:down

-- Every Link code is lost. The chats that were linked with one stay linked.
DROP TABLE link_codes;
