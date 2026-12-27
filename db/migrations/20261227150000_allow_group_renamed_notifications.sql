-- migrate:up

ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('member_joined', 'group_renamed'));

-- migrate:down

-- Fails, and changes nothing, once a `group_renamed` is stored: no other type fits its data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('member_joined'));
