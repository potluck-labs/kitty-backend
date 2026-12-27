-- migrate:up

-- The Invite codes that Groups are joined with. Each has a row of its own, so a Group can get a
-- new code while the old one stays known as revoked.
CREATE TABLE invite_codes (
  -- At least 128 random bits, so at least 22 characters. At most 32 fit a Channel's link.
  code text PRIMARY KEY CHECK (code ~ '^[A-Za-z0-9_-]{22,32}$'),
  group_id uuid NOT NULL REFERENCES groups (id),
  -- NULL on a code that never expires, as a Group's own code doesn't.
  expires_at timestamptz,
  -- Set when the code stops working for good.
  revoked_at timestamptz
);

CREATE UNIQUE INDEX invite_codes_one_active_per_group
  ON invite_codes (group_id) WHERE revoked_at IS NULL;

-- A code for each Group there is, except the Personal Groups, which no one else can join. A
-- random UUID has 122 random bits, so each code hashes two and keeps 144 bits, as the backend's
-- own codes have. That is 24 characters, with no padding.
INSERT INTO invite_codes (code, group_id)
SELECT
  translate(
    encode(
      substring(
        sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())) FROM 1 FOR 18
      ),
      'base64'
    ),
    '+/',
    '-_'
  ),
  id
FROM groups
WHERE personal_user_id IS NULL;

GRANT SELECT, INSERT, UPDATE (revoked_at) ON invite_codes TO kitty_app;

-- migrate:down

-- Every Invite code is lost. Migrating up again gives each Group a new one.
DROP TABLE invite_codes;
