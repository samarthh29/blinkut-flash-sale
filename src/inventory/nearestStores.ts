import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";
import { Gate, refuseLate, tooBusy } from "../shared/overload.ts";

type NearestRoute = {
  Params: { productId: string };
  Querystring: { store_id?: string; lat?: number; lng?: number; qty: number; max_km: number };
};

const schema = {
  params: {
    type: "object",
    required: ["productId"],
    properties: { productId: { type: "string", minLength: 1 } },
  },
  querystring: {
    type: "object",
    // Near a store, such as the one that is sold out, or near the buyer.
    anyOf: [{ required: ["store_id"] }, { required: ["lat", "lng"] }],
    properties: {
      store_id: { type: "string", minLength: 1 },
      lat: { type: "number", minimum: -90, maximum: 90 },
      lng: { type: "number", minimum: -180, maximum: 180 },
      qty: { type: "integer", minimum: 1, maximum: 1_000_000, default: 1 },
      // Delivery takes minutes, so a store far away does not help.
      max_km: { type: "number", exclusiveMinimum: 0, maximum: 100, default: 10 },
    },
  },
};

// The distance between two points on a globe with a radius of 6371 km (the haversine formula).
// least(1, ...) is for rounding: asin fails on 1.0000000001. With 500 stores, working out every
// distance is quick, so we need no special index for locations.
const NEAREST_SQL = `
  SELECT store_id, name, available, round(km::numeric, 2)::float8 AS distance_km
  FROM (
    SELECT st.id AS store_id, st.name, s.available,
      2 * 6371 * asin(least(1, sqrt(
        sin(radians(st.lat - $2) / 2) ^ 2 +
        cos(radians($2)) * cos(radians(st.lat)) * sin(radians(st.lng - $3) / 2) ^ 2
      ))) AS km
    FROM inventory.stock AS s
    JOIN inventory.stores AS st ON st.id = s.store_id
    WHERE s.product_id = $1 AND s.available >= $4
  ) AS stores
  WHERE km <= $5
  ORDER BY km, store_id
  LIMIT 3`;

// When a product sells out, hundreds of buyers may search at once. They get few of our database
// connections, so they cannot slow down the reserves.
const gate = new Gate(3);

// Only suggests stores. It holds nothing, so the buyer still has to reserve at the new store, and
// that can answer 409 if others were faster. That is why we give three stores and not one.
export function nearestStoresRoute(app: FastifyInstance): void {
  app.get<NearestRoute>(
    "/api/products/:productId/nearest-stores",
    { schema, onRequest: refuseLate },
    async (request, reply) => {
      const { store_id, lat, lng, qty, max_km } = request.query;

      const result = await gate.run(async () => {
        let from = { lat, lng };
        if (store_id !== undefined) {
          const store = await pool.query("SELECT lat, lng FROM inventory.stores WHERE id = $1", [store_id]);
          if (!store.rows[0]) return "unknown store";
          from = store.rows[0];
        }
        const values = [request.params.productId, from.lat, from.lng, qty, max_km];
        return (await pool.query(NEAREST_SQL, values)).rows;
      });

      if (!result) return tooBusy(reply);
      if (result === "unknown store") return reply.code(404).send({ error: "Store not found" });
      return { stores: result };
    },
  );
}
