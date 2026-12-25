import type { FastifyBaseLogger } from "fastify";
import { createClient } from "redis";

export type Redis = ReturnType<typeof connectRedis>;

// Connects in the background and keeps trying, so a service can start and work without Redis.
export function connectRedis(log: Pick<FastifyBaseLogger, "error">) {
  const client = createClient({
    socket: {
      host: process.env.REDIS_HOST ?? "127.0.0.1",
      port: Number(process.env.REDIS_PORT ?? 6379),
      reconnectStrategy: (retries) => Math.min(retries * 200, 3000),
    },
    // While Redis is down, fail at once instead of waiting. Our loops try again later.
    disableOfflineQueue: true,
  });
  client.on("error", (error) => log.error(error, "Redis connection problem"));
  client.connect().catch((error) => log.error(error, "Redis connection failed"));
  return client;
}
