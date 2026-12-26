import { startConsumer } from "../shared/consumer.ts";
import { connectRedis } from "../shared/redis.ts";
import { createReplay } from "../shared/replay.ts";
import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";
import { notifyBuyers } from "./notify.ts";

const app = buildApp({ logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3004),
});
const redis = connectRedis(app.log);
const stopConsumer = startConsumer(redis, app.log, {
  stream: "order-events",
  group: "notification",
  handle: (events) => notifyBuyers(events, app.log),
  // Redis may have lost events we never read. Asking for all of them again is safe,
  // because buyers get one message per event.
  onNewGroup: createReplay(process.env.CHECKOUT_URL ?? "http://127.0.0.1:3001"),
});

// When asked to stop, finish the current requests and events before exiting.
onShutdown(() => Promise.all([app.close(), stopConsumer()]));
