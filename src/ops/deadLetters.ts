import type { FastifyInstance, FastifyRequest } from "fastify";
import { inTransaction, pool } from "../shared/db.ts";
import type { Redis } from "../shared/redis.ts";
import { isSecret } from "../shared/serviceAuth.ts";

const BATCH_SIZE = 500;

// For the project owner: shows the events that readers set aside, and sends them again once the
// cause is fixed. Not public, because events contain user IDs.
export function deadLetterRoutes(app: FastifyInstance, adminToken: string, redis: Redis): void {
  const isAdmin = (request: FastifyRequest) => isSecret(request.headers["x-admin-token"], adminToken);
  const refused = { error: "Missing or invalid admin token" };

  app.get("/api/ops/dead-letters", async (request, reply) => {
    if (!isAdmin(request)) return reply.code(401).send(refused);
    const { rows } = await pool.query(
      `SELECT id::int, stream, consumer_group, event, error, failed_at
       FROM ops.dead_letters WHERE replayed_at IS NULL ORDER BY id LIMIT 100`,
    );
    return { dead_letters: rows };
  });

  // Puts them back at the end of their stream. If an event fails again, it simply returns here as
  // a new row. It is old news by now, but readers already ignore old and repeated events.
  app.post("/api/ops/dead-letters/replay", async (request, reply) => {
    if (!isAdmin(request)) return reply.code(401).send(refused);
    const replayed = await inTransaction(async (db) => {
      // SKIP LOCKED: two replays at the same time share the work instead of doing it twice.
      const { rows } = await db.query<{ id: string; stream: string; event: string }>(
        `SELECT id, stream, event FROM ops.dead_letters
         WHERE replayed_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [BATCH_SIZE],
      );
      // Send first, mark second, like the outbox: a crash can repeat an event but not lose it.
      for (const { stream, event } of rows) await redis.xAdd(stream, "*", { event });
      await db.query("UPDATE ops.dead_letters SET replayed_at = now() WHERE id = ANY($1)", [
        rows.map((row) => row.id),
      ]);
      return rows.length;
    });
    request.log.info({ count: replayed }, "Dead letters sent again");
    return { replayed };
  });
}
