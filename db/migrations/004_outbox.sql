-- Goes up by one on every change to a stock row, so readers can tell which event is newer.
ALTER TABLE inventory.stock ADD COLUMN version bigint NOT NULL DEFAULT 1;

-- Events waiting to be sent. They are written in the same transaction as the stock change,
-- so we can never have a change without its event, or an event without its change.
-- Rows stay after sending, so all events can be replayed later.
CREATE TABLE inventory.outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type         text NOT NULL,
  data         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

-- Finds unsent events without reading the sent ones.
CREATE INDEX outbox_unsent ON inventory.outbox (id) WHERE published_at IS NULL;

-- A trigger is a function Postgres runs by itself on every change to a table.
-- Reserve, confirm, release, the sweeper and eval/setup all change stock. With triggers,
-- none of them can forget the event, and neither can code we add later.
CREATE FUNCTION inventory.next_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

CREATE TRIGGER stock_next_version BEFORE UPDATE ON inventory.stock
  FOR EACH ROW EXECUTE FUNCTION inventory.next_version();

-- The event carries the full new state, not just the difference. A reader that misses
-- an event is correct again after the next one.
CREATE FUNCTION inventory.save_stock_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO inventory.outbox (type, data)
  SELECT 'StockChanged', jsonb_build_object(
    'store_id', NEW.store_id,
    'product_id', NEW.product_id,
    'product_name', p.name,
    'price_paise', p.price_paise,
    'total', NEW.total,
    'available', NEW.available,
    'reserved', NEW.reserved,
    'sold', NEW.sold,
    'version', NEW.version
  )
  FROM inventory.products AS p WHERE p.id = NEW.product_id;
  RETURN NULL;
END $$;

CREATE TRIGGER stock_save_event AFTER INSERT OR UPDATE ON inventory.stock
  FOR EACH ROW EXECUTE FUNCTION inventory.save_stock_event();

-- Stock that existed before this migration gets a first event too.
UPDATE inventory.stock SET version = version;
