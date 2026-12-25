import { pool } from "../shared/db.ts";
import type { Event } from "../shared/outbox.ts";

// Each event carries the full new state, so for each product only the newest one matters.
// The WHERE at the end skips events older than what we have, which makes repeats harmless.
const SAVE_SQL = `
  INSERT INTO catalog.products AS p
    (store_id, product_id, name, price_paise, available, version, updated_at)
  SELECT store_id, product_id, product_name, price_paise, available, version, occurred_at
  FROM jsonb_to_recordset($1::jsonb) AS e(
    store_id text, product_id text, product_name text, price_paise integer,
    available integer, version bigint, occurred_at timestamptz)
  ON CONFLICT (store_id, product_id) DO UPDATE
  SET name = excluded.name, price_paise = excluded.price_paise, available = excluded.available,
      version = excluded.version, updated_at = excluded.updated_at
  WHERE p.version < excluded.version`;

// Updates the catalog from a batch of events.
export async function applyStockEvents(events: Event[]): Promise<void> {
  // 500 sales of one product become a single write.
  const newest = new Map<string, Record<string, unknown>>();
  for (const event of events) {
    if (event.type !== "StockChanged") continue;
    const key = JSON.stringify([event.data.store_id, event.data.product_id]);
    const known = newest.get(key);
    if (!known || Number(known.version) < Number(event.data.version)) {
      newest.set(key, { ...event.data, occurred_at: event.occurred_at });
    }
  }
  if (newest.size > 0) await pool.query(SAVE_SQL, [JSON.stringify([...newest.values()])]);
}
