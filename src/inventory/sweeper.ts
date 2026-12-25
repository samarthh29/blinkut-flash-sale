import type { FastifyBaseLogger } from "fastify";
import { pool } from "../shared/db.ts";
import { repeat } from "../shared/repeat.ts";

const BATCH_SIZE = 500;

// Ends holds whose time is up and gives their units back, all in one statement:
//   1. "due" picks a batch of expired holds and locks them. SKIP LOCKED passes over any hold
//      that is being confirmed or released right now, instead of waiting for it.
//   2. "expired" marks them EXPIRED.
//   3. "totals" adds up the units per product, because one product can have many expired holds.
//   4. The last UPDATE moves those units from reserved back to available.
const SWEEP_SQL = `
  WITH due AS MATERIALIZED (
    SELECT id FROM inventory.reservations
    WHERE status = 'HELD' AND expires_at <= now()
    ORDER BY expires_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
  ), expired AS (
    UPDATE inventory.reservations AS r SET status = 'EXPIRED'
    FROM due WHERE r.id = due.id
    RETURNING r.store_id, r.product_id, r.qty
  ), totals AS (
    SELECT store_id, product_id, sum(qty)::int AS qty, count(*)::int AS holds
    FROM expired GROUP BY store_id, product_id
  )
  UPDATE inventory.stock AS s
  SET reserved = s.reserved - totals.qty, available = s.available + totals.qty
  FROM totals
  WHERE s.store_id = totals.store_id AND s.product_id = totals.product_id
  RETURNING totals.holds`;

// Runs one batch and returns how many holds it ended.
export async function sweepExpired(): Promise<number> {
  const result = await pool.query<{ holds: number }>(SWEEP_SQL, [BATCH_SIZE]);
  return result.rows.reduce((sum, row) => sum + row.holds, 0);
}

// Keeps sweeping until the returned function is called.
export function startSweeper(log: FastifyBaseLogger): () => Promise<void> {
  return repeat("Sweep", log, async () => {
    const ended = await sweepExpired();
    if (ended > 0) log.info({ ended }, "Expired holds returned to stock");
    return ended >= BATCH_SIZE; // A full batch means more are probably waiting.
  });
}
