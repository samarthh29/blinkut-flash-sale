import { startConsumer } from "../shared/consumer.ts";
import { connectRedis } from "../shared/redis.ts";
import { createReplay } from "../shared/replay.ts";
import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";
import { applyStockEvents } from "./applyEvents.ts";
import { WaitingRoom } from "./waitingRoom.ts";

const replay = createReplay(process.env.INVENTORY_URL ?? "http://127.0.0.1:3000");
// The waiting room needs its own connection: the consumer below blocks the other one.
const roomRedis = connectRedis(console);
const room = new WaitingRoom(roomRedis);
const app = buildApp({ replay, room, adminToken: process.env.ADMIN_TOKEN, logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3003),
});
const redis = connectRedis(app.log);
const stopConsumer = startConsumer(redis, app.log, {
  stream: "stock-events",
  group: "catalog",
  handle: applyStockEvents,
  // Redis may have lost events we never read, so ask for all of them again.
  onNewGroup: replay,
});

// When asked to stop, finish the current requests and events before exiting.
onShutdown(() => Promise.all([app.close(), stopConsumer()]));
