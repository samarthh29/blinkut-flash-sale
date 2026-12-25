import Fastify from "fastify";
import { pool } from "./db.ts";
import { evalSetupRoute } from "./evalSetup.ts";
import { reserveRoute } from "./reserve.ts";
import { settleRoutes } from "./settle.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { evalEnabled: boolean; logger: boolean }) {
  const app = Fastify({ logger: options.logger });

  // Docker calls this to check that the service is up and can reach its database.
  app.get("/health", { logLevel: "warn" }, async () => {
    await pool.query("SELECT 1");
    return { status: "ok" };
  });

  // When the flag is off the route does not exist, so callers get a 404.
  if (options.evalEnabled) evalSetupRoute(app);
  reserveRoute(app);
  settleRoutes(app);

  return app;
}
