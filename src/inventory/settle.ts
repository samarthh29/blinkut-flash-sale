import type { FastifyInstance } from "fastify";
import { isFromOurServices } from "../shared/serviceAuth.ts";
import { pool } from "../shared/db.ts";

// A hold ends in one of two ways here:
//   confirm: the buyer paid, so the units move from reserved to sold
//   release: the payment failed, so the units move from reserved back to available
//
// In both statements, "ended" changes the reservation only if it is still HELD, and the
// stock moves only if "ended" changed a row. If two calls arrive together, the second waits
// for the first, sees the hold has already ended, and moves nothing.
const CONFIRM_SQL = `
  WITH ended AS (
    UPDATE inventory.reservations SET status = 'CONFIRMED'
    WHERE id = $1 AND status = 'HELD'
    RETURNING store_id, product_id, qty
  )
  UPDATE inventory.stock AS s
  SET reserved = s.reserved - ended.qty, sold = s.sold + ended.qty
  FROM ended
  WHERE s.store_id = ended.store_id AND s.product_id = ended.product_id`;

const RELEASE_SQL = `
  WITH ended AS (
    UPDATE inventory.reservations SET status = 'RELEASED'
    WHERE id = $1 AND status = 'HELD'
    RETURNING store_id, product_id, qty
  )
  UPDATE inventory.stock AS s
  SET reserved = s.reserved - ended.qty, available = s.available + ended.qty
  FROM ended
  WHERE s.store_id = ended.store_id AND s.product_id = ended.product_id`;

type Outcome = { found: boolean; ok: boolean; status?: string };

// Runs the SQL. If nothing changed, looks up why. A repeated call is fine when the hold
// already ended the way the caller wanted, so callers can safely retry.
async function settle(sql: string, id: string, okStatuses: string[]): Promise<Outcome> {
  const changed = await pool.query(sql, [id]);
  if (changed.rowCount === 1) return { found: true, ok: true, status: okStatuses[0] };

  const current = await pool.query<{ status: string }>(
    "SELECT status FROM inventory.reservations WHERE id = $1",
    [id],
  );
  const status = current.rows[0]?.status;
  if (!status) return { found: false, ok: false };
  return { found: true, ok: okStatuses.includes(status), status };
}

const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
};

// Internal routes: the checkout service calls these, never the app or website.
export function settleRoutes(app: FastifyInstance): void {
  const addRoute = (action: string, sql: string, okStatuses: string[]) =>
    app.post<{ Params: { id: string } }>(
      `/internal/reservations/:id/${action}`,
      { schema: { params: paramsSchema } },
      async (request, reply) => {
        if (!isFromOurServices(request.headers["x-service-token"])) {
          return reply.code(401).send({ error: "Missing or invalid service token" });
        }

        const { found, ok, status } = await settle(sql, request.params.id, okStatuses);
        if (!found) return reply.code(404).send({ error: "Reservation not found" });
        if (!ok) return reply.code(409).send({ error: `Reservation is ${status}`, status });
        return { status };
      },
    );

  addRoute("confirm", CONFIRM_SQL, ["CONFIRMED"]);
  // An expired hold has already given its units back, so releasing it is also fine.
  addRoute("release", RELEASE_SQL, ["RELEASED", "EXPIRED"]);
}
