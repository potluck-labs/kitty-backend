-- migrate:up

-- How delivery ended. A Channel can ack a Notification again, but only the first ack counts, and a
-- later one changes nothing. An hourly job deletes the row 30 days after its ack, because `data`
-- holds names.
ALTER TABLE notifications
  ADD COLUMN acked_at timestamptz,
  ADD COLUMN ack_result text CHECK (ack_result IN ('delivered', 'unreachable')),
  ADD CONSTRAINT notifications_ack_has_a_time_and_a_result CHECK (
    (acked_at IS NULL) = (ack_result IS NULL)
  );

-- A pull reads only what isn't acked, and most rows are acked ones waiting out their 30 days.
DROP INDEX notifications_channel_id_idx;
CREATE INDEX notifications_not_acked_idx ON notifications (channel, id) WHERE acked_at IS NULL;

-- For the hourly job.
CREATE INDEX notifications_acked_at_idx ON notifications (acked_at) WHERE acked_at IS NOT NULL;

GRANT UPDATE (acked_at, ack_result), DELETE ON notifications TO kitty_app;

-- migrate:down

REVOKE UPDATE (acked_at, ack_result), DELETE ON notifications FROM kitty_app;

DROP INDEX notifications_acked_at_idx;
DROP INDEX notifications_not_acked_idx;
CREATE INDEX notifications_channel_id_idx ON notifications (channel, id);

ALTER TABLE notifications
  DROP CONSTRAINT notifications_ack_has_a_time_and_a_result,
  DROP COLUMN ack_result,
  DROP COLUMN acked_at;
