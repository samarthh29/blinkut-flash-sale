-- Flash products can only be reserved with a pass from the waiting room. Off by default.
ALTER TABLE inventory.stock ADD COLUMN flash boolean NOT NULL DEFAULT false;
ALTER TABLE catalog.products ADD COLUMN flash boolean NOT NULL DEFAULT false;

-- The same function as in 004_outbox.sql, with "flash" added to the event.
CREATE OR REPLACE FUNCTION inventory.save_stock_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO inventory.outbox (type, data)
  SELECT 'StockChanged', jsonb_build_object(
    'store_id', NEW.store_id,
    'product_id', NEW.product_id,
    'product_name', p.name,
    'price_paise', p.price_paise,
    'flash', NEW.flash,
    'total', NEW.total,
    'available', NEW.available,
    'reserved', NEW.reserved,
    'sold', NEW.sold,
    'version', NEW.version
  )
  FROM inventory.products AS p WHERE p.id = NEW.product_id;
  RETURN NULL;
END $$;
