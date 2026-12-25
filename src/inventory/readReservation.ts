import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";
import { isFromOurServices } from "../shared/serviceAuth.ts";

// What the checkout service gets when it asks about a hold.
export interface Reservation {
  user_id: string;
  store_id: string;
  product_id: string;
  qty: number;
  status: "HELD" | "CONFIRMED" | "RELEASED" | "EXPIRED";
  price_paise: number;
}

const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
};

// Internal route: only our own services may call it.
export function readReservationRoute(app: FastifyInstance): void {
  app.get<{ Params: { id: string } }>(
    "/internal/reservations/:id",
    { schema: { params: paramsSchema } },
    async (request, reply) => {
      if (!isFromOurServices(request.headers["x-service-token"])) {
        return reply.code(401).send({ error: "Missing or invalid service token" });
      }

      const result = await pool.query<Reservation>(
        `SELECT r.user_id, r.store_id, r.product_id, r.qty, r.status, p.price_paise
         FROM inventory.reservations AS r
         JOIN inventory.products AS p ON p.id = r.product_id
         WHERE r.id = $1`,
        [request.params.id],
      );
      return result.rows[0] ?? reply.code(404).send({ error: "Reservation not found" });
    },
  );
}
