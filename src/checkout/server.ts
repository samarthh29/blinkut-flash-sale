import { numberEnv } from "../shared/env.ts";
import { sendToStream, startPublisher } from "../shared/outbox.ts";
import { connectRedis } from "../shared/redis.ts";
import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";
import { createClients } from "./clients.ts";
import { startWorker } from "./saga.ts";

const clients = createClients(
  process.env.INVENTORY_URL ?? "http://127.0.0.1:3000",
  process.env.PAYMENT_URL ?? "http://127.0.0.1:3002",
);
const timeoutSeconds = numberEnv("PAYMENT_TIMEOUT_SECONDS", 60);
const app = buildApp({ clients, logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3001),
});
const stopWorker = startWorker(clients, timeoutSeconds, app.log);
const redis = connectRedis(app.log);
const stopPublisher = startPublisher("checkout", sendToStream(redis, "order-events"), app.log);

// When asked to stop, finish the current requests and worker run before exiting.
onShutdown(() => Promise.all([app.close(), stopWorker(), stopPublisher()]));
