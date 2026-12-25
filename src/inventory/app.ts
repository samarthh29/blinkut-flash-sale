import Fastify from "fastify";
import { healthRoute } from "../shared/health.ts";
import { evalSetupRoute } from "./evalSetup.ts";
import { readReservationRoute } from "./readReservation.ts";
import { reserveRoute } from "./reserve.ts";
import { settleRoutes } from "./settle.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { evalEnabled: boolean; logger: boolean }) {
  const app = Fastify({ logger: options.logger });

  healthRoute(app);
  // When the flag is off the route does not exist, so callers get a 404.
  if (options.evalEnabled) evalSetupRoute(app);
  reserveRoute(app);
  readReservationRoute(app);
  settleRoutes(app);

  return app;
}
