-- migrate:up

-- Roles belong to the whole Postgres cluster, so they can exist before this migration runs.
-- Every environment starts Postgres with kitty_owner as its first user, and migrations log in as
-- kitty_owner (local ADR 0001). This creates kitty_owner only on a cluster set up another way.
-- No role gets a password here. Login passwords come from secrets.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kitty_owner') THEN
    CREATE ROLE kitty_owner LOGIN;
    GRANT USAGE, CREATE ON SCHEMA public TO kitty_owner;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kitty_app') THEN
    CREATE ROLE kitty_app LOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO kitty_app;

-- kitty_owner owns everything below, whichever role runs this migration. A table's owner can
-- always change it, so kitty_app owns nothing and gets only the rights it needs (ADR 0013).
SET LOCAL ROLE kitty_owner;

-- Ids are UUIDv7 strings that the backend makes, so no id has a default, and a check refuses
-- any other UUID version. A name's length limit counts code points, as `char_length` does. A
-- `name_key` column holds the name's match key from the channel API's matching rule. An empty
-- key means the name has no letter or digit, so a check refuses it.

-- users module ---------------------------------------------------------------------------------

CREATE TABLE users (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  -- An IANA name. The backend checks it, because Postgres also accepts abbreviations and offsets.
  time_zone text NOT NULL DEFAULT 'Europe/Berlin' CHECK (time_zone <> ''),
  -- Exactly one Personal Group and exactly one Untracked money: each column is NOT NULL, and its
  -- foreign key below says the row it names is this User's. The keys are checked at commit, so
  -- sign-up can write the User before the rows it names.
  personal_group_id uuid NOT NULL,
  untracked_money_id uuid NOT NULL,
  -- `null` until the User adds an Account.
  default_account_id uuid,
  CONSTRAINT users_default_account_is_not_untracked_money
    CHECK (default_account_id <> untracked_money_id)
);

CREATE TABLE channel_identities (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  user_id uuid NOT NULL REFERENCES users (id),
  channel text NOT NULL CHECK (channel IN ('telegram')),
  -- The Channel's own user id, such as a Telegram user id. A value, never a key or a Kitty id.
  channel_user_id text NOT NULL CHECK (channel_user_id <> ''),
  -- The latest username, without the `@`, or `null` if the person has none.
  username text CHECK (username <> '' AND username NOT LIKE '@%'),
  CONSTRAINT channel_identities_one_per_user_and_channel UNIQUE (user_id, channel),
  CONSTRAINT channel_identities_channel_user_id_key UNIQUE (channel, channel_user_id)
);

-- A username names at most one Channel identity in a Channel at a time, ignoring case.
CREATE UNIQUE INDEX channel_identities_username_key
  ON channel_identities (channel, lower(username));

-- The accepted notice records. A User accepts each notice version once.
CREATE TABLE notice_acceptances (
  user_id uuid NOT NULL REFERENCES users (id),
  version integer NOT NULL CHECK (version >= 1),
  accepted_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, version)
);

CREATE TABLE accounts (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  user_id uuid NOT NULL REFERENCES users (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  name_key text NOT NULL CHECK (name_key <> ''),
  closed_at timestamptz,
  -- A deleted Account keeps its row, and its name becomes free.
  deleted_at timestamptz,
  -- The target of the users foreign keys, which check that an Account is the User's own.
  CONSTRAINT accounts_id_user_id_key UNIQUE (id, user_id)
);

-- Account names are unique among one User's open and Closed Accounts. Deleted ones don't count.
CREATE UNIQUE INDEX accounts_name_key ON accounts (user_id, name_key) WHERE deleted_at IS NULL;

-- groups module --------------------------------------------------------------------------------

CREATE TABLE groups (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  -- Group names are not unique, so they have no key column. The backend checks that a name
  -- holds a letter or digit.
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  -- The Group owner. The foreign key below says they are a User Member of this Group.
  owner_user_id uuid NOT NULL REFERENCES users (id),
  -- Set only on a Personal Group, to its User, who is also its Group owner for good.
  personal_user_id uuid REFERENCES users (id),
  ended_at timestamptz,
  CONSTRAINT groups_one_personal_group_per_user UNIQUE (personal_user_id),
  CONSTRAINT groups_personal_group_is_owned_by_its_user CHECK (personal_user_id = owner_user_id),
  -- The target of the users foreign key to the Personal Group.
  CONSTRAINT groups_id_personal_user_id_key UNIQUE (id, personal_user_id)
);

CREATE TABLE members (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  group_id uuid NOT NULL REFERENCES groups (id),
  -- Every Member is a User Member until Placeholder Members come.
  user_id uuid NOT NULL REFERENCES users (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  name_key text NOT NULL CHECK (name_key <> ''),
  left_at timestamptz,
  CONSTRAINT members_one_per_user_and_group UNIQUE (group_id, user_id)
);

-- Member names are unique among a Group's current Members (ADR 0011). A Former Member's name is
-- free, because a removed User's Placeholder Member takes the same name (ADR 0015).
CREATE UNIQUE INDEX members_name_key ON members (group_id, name_key) WHERE left_at IS NULL;

ALTER TABLE groups
  ADD CONSTRAINT groups_owner_is_a_member
    FOREIGN KEY (id, owner_user_id) REFERENCES members (group_id, user_id)
    DEFERRABLE INITIALLY DEFERRED;

-- ledger module --------------------------------------------------------------------------------

CREATE TABLE categories (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  group_id uuid NOT NULL REFERENCES groups (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  name_key text NOT NULL CHECK (name_key <> ''),
  -- A Group's Categories list by this, so the default Categories keep their fixed order.
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  CONSTRAINT categories_name_key UNIQUE (group_id, name_key),
  CONSTRAINT categories_sort_order_key UNIQUE (group_id, sort_order)
);

-- The users foreign keys, now that their targets exist ------------------------------------------

ALTER TABLE users
  ADD CONSTRAINT users_personal_group_fkey
    FOREIGN KEY (personal_group_id, id) REFERENCES groups (id, personal_user_id)
    DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT users_untracked_money_fkey
    FOREIGN KEY (untracked_money_id, id) REFERENCES accounts (id, user_id)
    DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT users_default_account_fkey
    FOREIGN KEY (default_account_id, id) REFERENCES accounts (id, user_id);

-- HTTP edge ------------------------------------------------------------------------------------

-- The stored response to each request with an `Idempotency-Key`. Keys are scoped to the calling
-- Channel. A row is kept for 48 hours after `created_at`: Telegram redelivers an update for up to
-- 24 hours, so a retry always finds its response, and personal data in a stored body is gone
-- within two days.
CREATE TABLE idempotent_responses (
  channel text NOT NULL CHECK (channel IN ('telegram')),
  idempotency_key text NOT NULL CHECK (idempotency_key <> ''),
  -- A SHA-256 hash of the request.
  fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
  state text NOT NULL CHECK (state IN ('in_progress', 'done')),
  -- A 5xx is never stored, so a retry runs the request again.
  status smallint CHECK (status BETWEEN 200 AND 499),
  headers jsonb CHECK (jsonb_typeof(headers) = 'object'),
  -- The body as sent, so a replay is byte for byte the same. Empty for a response with no body.
  body text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (channel, idempotency_key),
  CONSTRAINT idempotent_responses_response_only_when_done CHECK (
    CASE state
      WHEN 'in_progress' THEN status IS NULL AND headers IS NULL AND body IS NULL
      ELSE status IS NOT NULL AND headers IS NOT NULL AND body IS NOT NULL
    END
  )
);

-- The cleanup deletes by age.
CREATE INDEX idempotent_responses_created_at_idx ON idempotent_responses (created_at);

-- kitty_app's rights ---------------------------------------------------------------------------

-- kitty_app may read and add rows, and update only the columns that can change, so ids and the
-- User a row belongs to stay fixed. It may delete nothing except stored idempotent responses.
GRANT SELECT, INSERT, UPDATE (time_zone, default_account_id) ON users TO kitty_app;
GRANT SELECT, INSERT, UPDATE (username) ON channel_identities TO kitty_app;
GRANT SELECT, INSERT ON notice_acceptances TO kitty_app;
GRANT SELECT, INSERT, UPDATE (name, name_key, closed_at, deleted_at) ON accounts TO kitty_app;
GRANT SELECT, INSERT, UPDATE (name, owner_user_id, ended_at) ON groups TO kitty_app;
GRANT SELECT, INSERT, UPDATE (name, name_key, left_at) ON members TO kitty_app;
GRANT SELECT, INSERT, UPDATE (name, name_key) ON categories TO kitty_app;
GRANT SELECT, INSERT, DELETE,
  UPDATE (fingerprint, state, status, headers, body, created_at)
  ON idempotent_responses TO kitty_app;

-- dbmate records this migration in schema_migrations next, as the role that logged in.
RESET ROLE;

-- migrate:down
