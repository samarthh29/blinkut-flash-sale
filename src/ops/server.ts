import { connectRedis } from "../shared/redis.ts";
import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";

const token = process.env.ADMIN_TOKEN;
const app = buildApp({ logger: true, admin: token ? { token, redis: connectRedis(console) } : undefined });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3005),
});

onShutdown(() => app.close());
