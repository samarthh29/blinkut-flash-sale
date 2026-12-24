-- Tables owned by the inventory service, the source of truth for stock.
-- A Postgres "schema" is a named group of tables, like a Java package.
CREATE SCHEMA inventory;

-- IDs are text because the API's callers choose them ("store-1", "42", ...).
CREATE TABLE inventory.stores (
  id   text PRIMARY KEY,
  name text NOT NULL,
  -- Location, used later to find the nearest store with stock.
  lat  double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng  double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);

CREATE TABLE inventory.products (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  -- Money as whole paise (Rs 1 = 100 paise), so there are no rounding errors.
  price_paise integer NOT NULL CHECK (price_paise >= 0)
);

-- One row per product per store. Every unit is in exactly one of three places:
--   available: can still be reserved
--   reserved:  held for someone who has not paid yet
--   sold:      paid for
CREATE TABLE inventory.stock (
  store_id   text NOT NULL REFERENCES inventory.stores (id),
  product_id text NOT NULL REFERENCES inventory.products (id),
  total      integer NOT NULL,
  available  integer NOT NULL CHECK (available >= 0),
  reserved   integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  sold       integer NOT NULL DEFAULT 0 CHECK (sold >= 0),
  PRIMARY KEY (store_id, product_id),
  -- Units can move between the three places but never appear or vanish.
  CONSTRAINT stock_adds_up CHECK (total = available + reserved + sold)
);

-- One row per hold. It starts as HELD and ends in one of the other states.
CREATE TABLE inventory.reservations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    text NOT NULL,
  store_id   text NOT NULL,
  product_id text NOT NULL,
  qty        integer NOT NULL CHECK (qty > 0),
  status     text NOT NULL DEFAULT 'HELD'
             CHECK (status IN ('HELD', 'CONFIRMED', 'RELEASED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, product_id) REFERENCES inventory.stock (store_id, product_id)
);

-- Helps the TTL sweeper find expired holds without reading the whole table.
-- It only contains HELD rows, so it stays small.
CREATE INDEX reservations_held_by_expiry
  ON inventory.reservations (expires_at)
  WHERE status = 'HELD';
