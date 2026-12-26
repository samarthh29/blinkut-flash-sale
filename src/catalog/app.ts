import { createApp } from "../shared/app.ts";
import { healthRoute } from "../shared/health.ts";
import { measureRequests } from "../shared/metrics.ts";
import type { Replay } from "../shared/replay.ts";
import { productsRoute } from "./products.ts";
import { rebuildRoute } from "./rebuild.ts";
import { type WaitingRoom, waitingRoomRoute } from "./waitingRoom.ts";

// Builds the app without opening a port, so tests can call it directly.
export function buildApp(options: {
  replay: Replay;
  room: WaitingRoom;
  adminToken?: string;
  logger: boolean;
}) {
  const app = createApp("catalog", options);
  measureRequests(app, "catalog");
  healthRoute(app);
  productsRoute(app);
  waitingRoomRoute(app, options.room);
  // Without an admin token the route does not exist, so callers get a 404.
  if (options.adminToken) rebuildRoute(app, options.adminToken, options.replay);
  return app;
}
