-- The ID of the request that made the order. Payments and retries come much later, in other
-- requests, and use this to log under the same ID. Empty for orders from before this change.
ALTER TABLE checkout.orders ADD COLUMN correlation_id text;

-- The same function as in 007_order_events.sql, with the ID added, so it travels with the event.
CREATE OR REPLACE FUNCTION checkout.save_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO checkout.outbox (type, data) VALUES (
    CASE NEW.status
      WHEN 'CONFIRMED' THEN 'OrderConfirmed'
      WHEN 'FAILED' THEN 'OrderFailed'
      WHEN 'REFUNDED' THEN 'OrderRefunded'
    END,
    jsonb_build_object(
      'order_id', NEW.id,
      'user_id', NEW.user_id,
      'store_id', NEW.store_id,
      'product_id', NEW.product_id,
      'qty', NEW.qty,
      'total_paise', NEW.total_paise,
      'correlation_id', NEW.correlation_id
    )
  );
  RETURN NULL;
END $$;

-- What each service measured, for dashboards and questions about the past.
CREATE SCHEMA ops;

-- Each service adds a few rows every 10 seconds, only for routes that were used. Rows are never
-- changed, so several copies of a service can write at the same time. Readers add them up.
CREATE TABLE ops.request_counts (
  saved_at timestamptz NOT NULL DEFAULT now(),
  service  text NOT NULL,
  route    text NOT NULL,
  status   integer NOT NULL,
  requests integer NOT NULL,
  total_ms bigint NOT NULL,
  -- How many requests took at most 10 ms, 25 ms and so on. See src/shared/metrics.ts.
  buckets  integer[] NOT NULL
);

CREATE INDEX request_counts_time ON ops.request_counts (saved_at);
