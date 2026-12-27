-- migrate:up

-- The outbox (ADR 0005): the Notifications that a Channel pulls, delivers, and acks. The
-- notifications module owns it. A row is written in the same database transaction as the change it
-- tells about.
CREATE TABLE notifications (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  -- The Channel that delivers it. No other Channel sees it.
  channel text NOT NULL CHECK (channel IN ('telegram')),
  type text NOT NULL CHECK (type IN ('member_joined')),
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('user')),
  recipient_user_id uuid REFERENCES users (id),
  -- Where the Channel sends it: for a User, their own id in the Channel, as it was at the time.
  recipient_external_id text NOT NULL CHECK (recipient_external_id <> ''),
  -- A copy of everything the message says, in the shape the contract gives this type. It holds
  -- names, and a later rename doesn't change them.
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  created_at timestamptz NOT NULL,
  -- Until then, no other pull gets it. NULL when it was never pulled.
  leased_until timestamptz,
  CONSTRAINT notifications_recipient_names_only_what_its_kind_needs CHECK (
    (recipient_user_id IS NOT NULL) = (recipient_kind = 'user')
  )
);

-- A pull reads one Channel's Notifications, the oldest first. A UUIDv7 starts with its time.
CREATE INDEX notifications_channel_id_idx ON notifications (channel, id);

GRANT SELECT, INSERT, UPDATE (leased_until) ON notifications TO kitty_app;

-- migrate:down

DROP TABLE notifications;
