import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";
import { Gate, refuseLate, tooBusy } from "../shared/overload.ts";

type RestockRoute = {
  Querystring: { store_id: string; window_minutes: number; cover_minutes: number };
};

const querystring = {
  type: "object",
  required: ["store_id"],
  properties: {
    store_id: { type: "string", minLength: 1 },
    // How far back we look to see how fast things sell.
    window_minutes: { type: "integer", minimum: 10, maximum: 1440, default: 60 },
    // How long the stock should last.
    cover_minutes: { type: "integer", minimum: 1, maximum: 1440, default: 30 },
  },
};

// 1. "demand" counts the units taken lately. Holds that expired or were released do not count,
//    because those units went back on the shelf.
// 2. "speed" turns that into units per minute, from the first hold until now. For a sold out
//    product it stops at the last hold: after that nobody could buy, and that is not low demand.
//    We count at least 10 minutes, because a rush of 10 seconds says little about the next hour.
// 3. The rest compares what we need with what is available, and lists the most urgent first.
const RESTOCK_SQL = `
  WITH demand AS (
    SELECT product_id, sum(qty)::int AS units, min(created_at) AS first_at, max(created_at) AS last_at
    FROM inventory.reservations
    WHERE store_id = $1 AND created_at > now() - make_interval(mins => $2)
      AND status IN ('HELD', 'CONFIRMED')
    GROUP BY product_id
  ), speed AS (
    SELECT s.product_id, p.name, s.available, d.units,
      d.units / greatest(10, extract(epoch FROM
        CASE WHEN s.available = 0 THEN d.last_at ELSE now() END - d.first_at) / 60)::float8 AS per_minute
    FROM demand AS d
    JOIN inventory.stock AS s ON s.store_id = $1 AND s.product_id = d.product_id
    JOIN inventory.products AS p ON p.id = d.product_id
  )
  SELECT product_id, name, available, units AS units_taken,
    round(per_minute::numeric, 2)::float8 AS units_per_minute,
    round((available / per_minute)::numeric, 1)::float8 AS minutes_left,
    ceil(per_minute * $3 - available)::int AS suggested_units
  FROM speed
  WHERE per_minute * $3 > available
  ORDER BY available / per_minute, per_minute DESC, product_id
  LIMIT 50`;

// One at a time, so this can never take database connections away from buyers.
const gate = new Gate(1);

// Only advice for the store's staff. It changes nothing, and it assumes that sales go on as they
// did. Buyers who got "Sold out" are not counted, so the real demand can be higher.
export function restockRoute(app: FastifyInstance): void {
  app.get<RestockRoute>(
    "/api/restock-suggestions",
    { schema: { querystring }, onRequest: refuseLate },
    async (request, reply) => {
      const { store_id, window_minutes, cover_minutes } = request.query;
      const result = await gate.run(async () => {
        const store = await pool.query("SELECT 1 FROM inventory.stores WHERE id = $1", [store_id]);
        if (store.rowCount === 0) return "unknown store";
        return (await pool.query(RESTOCK_SQL, [store_id, window_minutes, cover_minutes])).rows;
      });
      if (!result) return tooBusy(reply);
      if (result === "unknown store") return reply.code(404).send({ error: "Store not found" });
      return { suggestions: result };
    },
  );
}
