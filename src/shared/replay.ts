import type { FastifyInstance } from "fastify";
import { pool } from "./db.ts";
import type { OutboxSchema } from "./outbox.ts";
import { isFromOurServices } from "./serviceAuth.ts";
import { call } from "./serviceCall.ts";

const REPLAY_TIMEOUT_MS = 30_000;

// Marks every event as not sent, so the publisher sends them all again, after any new ones.
// Events keep their ID and version, so readers can tell a replayed event from a new one.
export async function replayEvents(schema: OutboxSchema): Promise<number> {
  const result = await pool.query(
    `UPDATE ${schema}.outbox SET published_at = NULL, replayed = true
     WHERE published_at IS NOT NULL`,
  );
  return result.rowCount ?? 0;
}

// Internal route: a reader calls this when it may have missed events.
export function replayRoute(app: FastifyInstance, schema: OutboxSchema): void {
  app.post("/internal/events/replay", async (request, reply) => {
    if (!isFromOurServices(request.headers["x-service-token"])) {
      return reply.code(401).send({ error: "Missing or invalid service token" });
    }
    const events = await replayEvents(schema);
    request.log.info({ events }, "Replaying events");
    return { events };
  });
}

export type Replay = () => Promise<number>;

// The other side: asks a service to send all its events again. Returns how many there are.
export function createReplay(serviceUrl: string): Replay {
  return async () => {
    const url = `${serviceUrl}/internal/events/replay`;
    const response = await call("POST", url, [200], undefined, REPLAY_TIMEOUT_MS);
    return ((await response.json()) as { events: number }).events;
  };
}
