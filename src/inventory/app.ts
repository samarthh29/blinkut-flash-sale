import Fastify from "fastify";
import { pool } from "../shared/db.ts";
import { healthRoute } from "../shared/health.ts";
import { evalSetupRoute } from "./evalSetup.ts";
import { readReservationRoute } from "./readReservation.ts";
import { replayRoute } from "./replay.ts";
import { reserveRoute } from "./reserve.ts";
import { settleRoutes } from "./settle.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { evalEnabled: boolean; logger: boolean }) {
  const app = Fastify({ logger: options.logger });

  // Events not sent yet. If this keeps growing, Redis is down or the publisher is stuck.
  healthRoute(app, async () => {
    const result = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM inventory.outbox WHERE published_at IS NULL",
    );
    return { events_waiting: result.rows[0]?.count };
  });
  // When the flag is off the route does not exist, so callers get a 404.
  if (options.evalEnabled) evalSetupRoute(app);
  reserveRoute(app);
  readReservationRoute(app);
  settleRoutes(app);
  replayRoute(app);

  return app;
}
