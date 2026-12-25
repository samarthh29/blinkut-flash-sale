-- Tables owned by the checkout service. It never reads the inventory tables:
-- it asks the inventory service over HTTP, so there are no foreign keys between the two.
CREATE SCHEMA checkout;

CREATE TABLE checkout.orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL,
  idempotency_key text NOT NULL,
  -- UNIQUE: a hold can be bought only once, whatever key is sent.
  reservation_id  uuid NOT NULL UNIQUE,
  -- Copied from the hold, so the order still makes sense if the price changes later.
  store_id        text NOT NULL,
  product_id      text NOT NULL,
  qty             integer NOT NULL CHECK (qty > 0),
  total_paise     bigint NOT NULL CHECK (total_paise >= 0),
  status          text NOT NULL DEFAULT 'PENDING_PAYMENT'
                  CHECK (status IN ('PENDING_PAYMENT', 'CONFIRMED', 'FAILED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- A repeated request from the same user finds the first order instead of adding another.
  UNIQUE (user_id, idempotency_key)
);
