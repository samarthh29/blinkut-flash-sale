-- The catalog's own copy of the stock, for showing products in the app.
-- Only the catalog service uses it, and it is built from events alone, so it can always be rebuilt.
CREATE SCHEMA catalog;

CREATE TABLE catalog.products (
  store_id    text NOT NULL,
  product_id  text NOT NULL,
  name        text NOT NULL,
  price_paise integer NOT NULL,
  available   integer NOT NULL,
  -- The version of the last event applied. Older events are ignored.
  version     bigint NOT NULL,
  -- When that change happened in inventory.
  updated_at  timestamptz NOT NULL,
  PRIMARY KEY (store_id, product_id)
);
