import { createApp } from "../shared/app.ts";
import { healthRoute } from "../shared/health.ts";
import { measureRequests } from "../shared/metrics.ts";
import { countWaiting } from "../shared/outbox.ts";
import { replayRoute } from "../shared/replay.ts";
import { checkoutRoutes } from "./checkout.ts";
import type { Clients } from "./clients.ts";
import { webhookRoute } from "./webhook.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { clients: Clients; logger: boolean }) {
  const app = createApp("checkout", options);
  measureRequests(app, "checkout");
  healthRoute(app, async () => ({ events_waiting: await countWaiting("checkout") }));
  checkoutRoutes(app, options.clients);
  webhookRoute(app, options.clients);
  replayRoute(app, "checkout");
  return app;
}
