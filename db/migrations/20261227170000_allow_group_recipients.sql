-- migrate:up

-- A Notification can go to a Group too, in its linked chat. `recipient_external_id` is then the
-- Channel's own id for that chat, as it was at the time.
ALTER TABLE notifications
  ADD COLUMN recipient_group_id uuid REFERENCES groups (id),
  DROP CONSTRAINT notifications_recipient_kind_check,
  ADD CONSTRAINT notifications_recipient_kind_check CHECK (recipient_kind IN ('user', 'group')),
  DROP CONSTRAINT notifications_recipient_names_only_what_its_kind_needs,
  ADD CONSTRAINT notifications_recipient_names_only_what_its_kind_needs CHECK (
    (recipient_user_id IS NOT NULL) = (recipient_kind = 'user')
    AND (recipient_group_id IS NOT NULL) = (recipient_kind = 'group')
  ),
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN ('member_joined', 'group_renamed', 'chat_linked')
  );

-- migrate:down

-- Fails, and changes nothing, once a Notification to a Group or a `chat_linked` is stored: a
-- Group is no User, and no other type fits the data.
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('member_joined', 'group_renamed')),
  DROP CONSTRAINT notifications_recipient_names_only_what_its_kind_needs,
  ADD CONSTRAINT notifications_recipient_names_only_what_its_kind_needs CHECK (
    (recipient_user_id IS NOT NULL) = (recipient_kind = 'user')
  ),
  DROP CONSTRAINT notifications_recipient_kind_check,
  ADD CONSTRAINT notifications_recipient_kind_check CHECK (recipient_kind IN ('user')),
  DROP COLUMN recipient_group_id;
