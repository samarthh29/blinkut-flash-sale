-- REFUNDED: the buyer paid, but the hold had already ended, so the money goes back.
ALTER TABLE checkout.orders DROP CONSTRAINT orders_status_check;
ALTER TABLE checkout.orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('PENDING_PAYMENT', 'CONFIRMED', 'FAILED', 'REFUNDED'));

ALTER TABLE checkout.orders
  -- What we know about the money. Empty until we hear something or give up waiting.
  -- It is saved before we act on it, so a crash or a slow service never loses a payment.
  ADD COLUMN payment_status text CHECK (payment_status IN ('SUCCEEDED', 'FAILED', 'TIMED_OUT')),
  -- When the payment provider accepted our request. Empty means it still has to be sent.
  ADD COLUMN payment_requested_at timestamptz,
  -- For demos: tells the mock provider to fail this payment, or never answer.
  ADD COLUMN mock_payment text CHECK (mock_payment IN ('fail', 'none'));

-- Helps the worker find unfinished orders. Finished orders are not in it, so it stays small.
CREATE INDEX orders_unfinished ON checkout.orders (created_at)
  WHERE status = 'PENDING_PAYMENT' OR (status = 'FAILED' AND payment_status = 'SUCCEEDED');

-- Webhooks we have already handled. The outcome is part of the key because some senders
-- reuse one ID for a whole payment: "failed" and a later "succeeded" are different news.
CREATE TABLE checkout.payment_events (
  order_id    uuid NOT NULL REFERENCES checkout.orders (id) ON DELETE CASCADE,
  event_id    text NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('SUCCEEDED', 'FAILED')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, event_id, outcome)
);
