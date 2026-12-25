import Fastify from "fastify";
import { healthRoute } from "../shared/health.ts";
import { productsRoute } from "./products.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { logger: boolean }) {
  const app = Fastify({ logger: options.logger });
  healthRoute(app);
  productsRoute(app);
  return app;
}
