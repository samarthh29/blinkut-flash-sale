import type { FastifyInstance } from "fastify";
import { readUserId } from "../shared/auth.ts";
import { pool } from "../shared/db.ts";
import { Gate, refuseLate, tooBusy, tryLater, UserLimiter } from "../shared/overload.ts";

interface ReserveBody {
  store_id: string;
  product_id: string;
  qty: number;
}

const bodySchema = {
  type: "object",
  required: ["store_id", "product_id", "qty"],
  properties: {
    store_id: { type: "string", minLength: 1 },
    product_id: { type: "string", minLength: 1 },
    qty: { type: "integer", minimum: 1, maximum: 1_000_000 },
  },
};

const TTL_SECONDS = Number(process.env.RESERVATION_TTL_SECONDS ?? 300);

// One statement does both jobs, so they succeed or fail together:
//   1. "taken" moves the units from available to reserved, but only if enough are left.
//   2. The INSERT adds a reservation only if step 1 changed a row.
//
// Why this cannot oversell: an UPDATE locks the stock row. A second request for the
// same product waits for the first, then checks "available >= qty" again on the new value.
const RESERVE_SQL = `
  WITH taken AS (
    UPDATE inventory.stock
    SET available = available - $4, reserved = reserved + $4
    WHERE store_id = $2 AND product_id = $3 AND available >= $4
    RETURNING store_id, product_id
  )
  INSERT INTO inventory.reservations (user_id, store_id, product_id, qty, expires_at)
  SELECT $1, store_id, product_id, $4, now() + make_interval(secs => $5)
  FROM taken
  RETURNING id`;

// Reserves may use half of our 20 database connections. The rest stay free for buyers who
// already have a hold: paying, confirming and giving units back must work even in a rush.
const gate = new Gate(10);
const limiter = new UserLimiter();

export function reserveRoute(app: FastifyInstance): void {
  app.post<{ Body: ReserveBody }>(
    "/api/cart/reserve",
    { schema: { body: bodySchema }, onRequest: refuseLate },
    async (request, reply) => {
      const userId = await readUserId(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "Missing or invalid token" });

      const wait = limiter.check(userId);
      if (wait > 0) return tryLater(reply, "Too many requests", wait);

      const { store_id, product_id, qty } = request.body;
      const result = await gate.run(() =>
        pool.query<{ id: string }>(RESERVE_SQL, [userId, store_id, product_id, qty, TTL_SECONDS]),
      );
      if (!result) return tooBusy(reply);

      // No row came back, so nothing was taken.
      const reservation = result.rows[0];
      if (!reservation) return reply.code(409).send({ error: "Sold out" });

      return { reservation_id: reservation.id };
    },
  );
}
