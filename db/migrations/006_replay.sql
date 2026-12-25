-- True when an event is being sent again. New events go first, so a replay never delays them.
ALTER TABLE inventory.outbox ADD COLUMN replayed boolean NOT NULL DEFAULT false;

-- Matches the order in which the publisher picks events.
DROP INDEX inventory.outbox_unsent;
CREATE INDEX outbox_unsent ON inventory.outbox (replayed, id) WHERE published_at IS NULL;
