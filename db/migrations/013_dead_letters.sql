-- Events that a reader could not handle after several tries (a "dead-letter queue"). They wait
-- here for a person, so that one broken event does not hold up all the events behind it.
CREATE TABLE ops.dead_letters (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stream         text NOT NULL,
  consumer_group text NOT NULL,
  entry_id       text NOT NULL,  -- Its ID in the Redis stream.
  event          text NOT NULL,  -- As it arrived. Not jsonb, because it may be broken JSON.
  error          text NOT NULL,
  failed_at      timestamptz NOT NULL DEFAULT now(),
  replayed_at    timestamptz,    -- When it was sent again. Empty while it waits.
  -- If we crash halfway, the same event is set aside again. That must not add a second row.
  UNIQUE (stream, consumer_group, entry_id)
);

CREATE INDEX dead_letters_waiting ON ops.dead_letters (id) WHERE replayed_at IS NULL;
