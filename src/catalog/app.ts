import Fastify from "fastify";
import { healthRoute } from "../shared/health.ts";
import type { Replay } from "../shared/replay.ts";
import { productsRoute } from "./products.ts";
import { rebuildRoute } from "./rebuild.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { replay: Replay; adminToken?: string; logger: boolean }) {
  const app = Fastify({ logger: options.logger });
  healthRoute(app);
  productsRoute(app);
  // Without an admin token the route does not exist, so callers get a 404.
  if (options.adminToken) rebuildRoute(app, options.adminToken, options.replay);
  return app;
}
