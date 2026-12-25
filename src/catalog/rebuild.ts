import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";
import { isSecret } from "../shared/serviceAuth.ts";
import { call } from "../shared/serviceCall.ts";

const REPLAY_TIMEOUT_MS = 30_000;

export type Replay = () => Promise<number>;

// Asks inventory to send all its events again. Returns how many there are.
export function createReplay(inventoryUrl: string): Replay {
  return async () => {
    const url = `${inventoryUrl}/internal/events/replay`;
    const response = await call("POST", url, [200], undefined, REPLAY_TIMEOUT_MS);
    return ((await response.json()) as { events: number }).events;
  };
}

// For the project owner: throws away the product list and builds it again from events.
// Lists are empty or out of date for a few seconds meanwhile. Reserving is not affected.
export function rebuildRoute(app: FastifyInstance, adminToken: string, replay: Replay): void {
  app.post("/api/admin/catalog/rebuild", async (request, reply) => {
    if (!isSecret(request.headers["x-admin-token"], adminToken)) {
      return reply.code(401).send({ error: "Missing or invalid admin token" });
    }
    // Delete first. If the replay then fails, calling this again finishes the job.
    const deleted = await pool.query("DELETE FROM catalog.products");
    const events = await replay();
    request.log.info({ deleted: deleted.rowCount, events }, "Rebuilding the catalog");
    return reply.code(202).send({ products_deleted: deleted.rowCount, events_replayed: events });
  });
}
