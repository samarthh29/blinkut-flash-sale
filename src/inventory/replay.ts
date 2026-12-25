import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";
import { isFromOurServices } from "../shared/serviceAuth.ts";

// Marks every event as not sent, so the publisher sends them all again, after any new ones.
// Events keep their ID and version, so readers can tell a replayed event from a new one.
export async function replayEvents(): Promise<number> {
  const result = await pool.query(
    `UPDATE inventory.outbox SET published_at = NULL, replayed = true
     WHERE published_at IS NOT NULL`,
  );
  return result.rowCount ?? 0;
}

// Internal route: the catalog calls this when it has to rebuild its copy.
export function replayRoute(app: FastifyInstance): void {
  app.post("/internal/events/replay", async (request, reply) => {
    if (!isFromOurServices(request.headers["x-service-token"])) {
      return reply.code(401).send({ error: "Missing or invalid service token" });
    }
    const events = await replayEvents();
    request.log.info({ events }, "Replaying events");
    return { events };
  });
}
