import { createApp } from "../shared/app.ts";
import { healthRoute } from "../shared/health.ts";
import { measureRequests } from "../shared/metrics.ts";
import { countWaiting } from "../shared/outbox.ts";
import { replayRoute } from "../shared/replay.ts";
import { evalSetupRoute } from "./evalSetup.ts";
import { nearestStoresRoute } from "./nearestStores.ts";
import { readReservationRoute } from "./readReservation.ts";
import { reserveRoute } from "./reserve.ts";
import { restockRoute } from "./restock.ts";
import { settleRoutes } from "./settle.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: { evalEnabled: boolean; logger: boolean }) {
  const app = createApp("inventory", options);
  measureRequests(app, "inventory");

  healthRoute(app, async () => ({ events_waiting: await countWaiting("inventory") }));
  // When the flag is off the route does not exist, so callers get a 404.
  if (options.evalEnabled) evalSetupRoute(app);
  reserveRoute(app);
  nearestStoresRoute(app);
  restockRoute(app);
  readReservationRoute(app);
  settleRoutes(app);
  replayRoute(app, "inventory");

  return app;
}
