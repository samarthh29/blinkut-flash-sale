import Fastify from "fastify";
import { healthRoute } from "../shared/health.ts";
import { checkoutRoutes } from "./checkout.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { inventoryUrl: string; logger: boolean }) {
  const app = Fastify({ logger: options.logger });
  healthRoute(app);
  checkoutRoutes(app, options.inventoryUrl);
  return app;
}
