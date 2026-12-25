-- Checkout's own outbox. It works exactly like inventory.outbox (see 004 and 006).
CREATE TABLE checkout.outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type         text NOT NULL,
  data         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  replayed     boolean NOT NULL DEFAULT false
);

CREATE INDEX outbox_unsent ON checkout.outbox (replayed, id) WHERE published_at IS NULL;

-- Saves an event in the same transaction as an order's new status.
CREATE FUNCTION checkout.save_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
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
      'total_paise', NEW.total_paise
    )
  );
  RETURN NULL;
END $$;

-- WHEN skips updates that leave the status alone, such as saving the payment result.
CREATE TRIGGER orders_save_event AFTER UPDATE ON checkout.orders
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION checkout.save_order_event();
