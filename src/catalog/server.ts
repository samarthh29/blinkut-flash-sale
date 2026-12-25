import { startConsumer } from "../shared/consumer.ts";
import { connectRedis } from "../shared/redis.ts";
import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";
import { applyStockEvents } from "./applyEvents.ts";

const app = buildApp({ logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3003),
});
const redis = connectRedis(app.log);
const stopConsumer = startConsumer(redis, "stock-events", "catalog", applyStockEvents, app.log);

// When asked to stop, finish the current requests and events before exiting.
onShutdown(() => Promise.all([app.close(), stopConsumer()]));
