import { readFileSync } from "node:fs";
import { createApp } from "../shared/app.ts";
import type { Redis } from "../shared/redis.ts";
import { healthRoute } from "../shared/health.ts";
import { deadLetterRoutes } from "./deadLetters.ts";
import { mcpRoute } from "./mcp.ts";
import { type Metrics, readMetrics } from "./readMetrics.ts";

const page = readFileSync(new URL("./dashboard.html", import.meta.url), "utf8");

// The time ranges to choose from, in minutes, and the size of one step in seconds.
const STEP_SECONDS: Record<number, number> = { 15: 30, 60: 60, 1440: 1800 };
const CACHE_MS = 5000;

// Builds the app without opening a port, so tests can call it directly.
// This service does not measure itself. Looking at the numbers should not change them.
// Without "admin" the dead-letter routes do not exist.
export function buildApp(options: { logger: boolean; admin?: { token: string; redis: Redis } }) {
  const app = createApp("ops", options);
  healthRoute(app);
  mcpRoute(app);
  if (options.admin) deadLetterRoutes(app, options.admin.token, options.admin.redis);

  app.get("/dashboard", async (_request, reply) =>
    reply
      .type("text/html; charset=utf-8")
      // The page may only talk to us, whatever ends up in it.
      .header("content-security-policy", "default-src 'self' 'unsafe-inline'")
      .send(page),
  );

  // Open to everyone, because it holds only counts: no buyers, orders or products. The short
  // cache means that many viewers cost the database no more than one.
  const cache = new Map<number, { metrics: Promise<Metrics>; loadedAt: number }>();
  app.get<{ Querystring: { minutes: number } }>(
    "/api/ops/metrics",
    {
      schema: {
        querystring: {
          type: "object",
          properties: { minutes: { type: "integer", enum: [15, 60, 1440], default: 15 } },
        },
      },
    },
    async (request) => {
      const { minutes } = request.query;
      const known = cache.get(minutes);
      if (known && Date.now() - known.loadedAt < CACHE_MS) return known.metrics;

      const to = new Date();
      const from = new Date(to.getTime() - minutes * 60_000);
      const metrics = readMetrics(from, to, STEP_SECONDS[minutes]!);
      cache.set(minutes, { metrics, loadedAt: Date.now() });
      metrics.catch(() => cache.delete(minutes)); // Never remember a failure.
      return metrics;
    },
  );

  return app;
}
