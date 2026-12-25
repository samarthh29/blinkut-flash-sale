import Fastify from "fastify";
import { healthRoute } from "../shared/health.ts";
import { checkoutRoutes } from "./checkout.ts";
import type { Clients } from "./clients.ts";
import { webhookRoute } from "./webhook.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { clients: Clients; logger: boolean }) {
  const app = Fastify({ logger: options.logger });
  healthRoute(app);
  checkoutRoutes(app, options.clients);
  webhookRoute(app, options.clients);
  return app;
}
