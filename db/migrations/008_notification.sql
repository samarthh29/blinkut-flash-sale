-- Messages for buyers. Only the notification service uses this table.
CREATE SCHEMA notification;

CREATE TABLE notification.notifications (
  -- The event that caused the message. As the primary key it allows one message per event,
  -- so an event that arrives twice cannot notify the buyer twice.
  event_id   text PRIMARY KEY,
  user_id    text NOT NULL,
  order_id   uuid NOT NULL,
  type       text NOT NULL,
  message    text NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE INDEX notifications_by_user ON notification.notifications (user_id, created_at DESC);
