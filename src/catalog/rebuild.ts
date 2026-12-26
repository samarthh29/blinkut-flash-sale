import type { FastifyInstance } from "fastify";
import type { Replay } from "../shared/replay.ts";
import { isSecret } from "../shared/serviceAuth.ts";
import { catalogPool } from "./db.ts";
import { productLists } from "./products.ts";

// For the project owner: throws away the product list and builds it again from events.
// Lists are empty or out of date for a few seconds meanwhile. Reserving is not affected.
export function rebuildRoute(app: FastifyInstance, adminToken: string, replay: Replay): void {
  app.post("/api/admin/catalog/rebuild", async (request, reply) => {
    if (!isSecret(request.headers["x-admin-token"], adminToken)) {
      return reply.code(401).send({ error: "Missing or invalid admin token" });
    }
    // Delete first. If the replay then fails, calling this again finishes the job.
    const deleted = await catalogPool.query("DELETE FROM catalog.products");
    productLists.clear();
    const events = await replay();
    request.log.info({ deleted: deleted.rowCount, events }, "Rebuilding the catalog");
    return reply.code(202).send({ products_deleted: deleted.rowCount, events_replayed: events });
  });
}
