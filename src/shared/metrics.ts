// Measures every request, for the three RED numbers: Rate, Errors and Duration.
//
// Counting happens in memory, which costs almost nothing per request. Every 10 seconds the
// counts go to the database as a few rows. So the history survives restarts, and we can still
// ask tomorrow what happened at 20:03.
import type { FastifyInstance } from "fastify";
import { pool } from "./db.ts";
import { arrivedAt } from "./overload.ts";
import { repeat } from "./repeat.ts";
import { saveLogs } from "./savedLogs.ts";

const SAVE_EVERY_MS = 10_000;

// Keeping every duration would be too much, so we count how many were at most 10 ms, 25 ms and
// so on. That is enough to estimate the p95. The last bucket is for anything slower.
export const BUCKET_LIMITS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000];

interface Line {
  route: string;
  status: number;
  requests: number;
  total_ms: number;
  buckets: number[];
}

export class RequestCounter {
  #lines = new Map<string, Line>();

  add(route: string, status: number, ms: number): void {
    const key = `${status} ${route}`;
    let line = this.#lines.get(key);
    if (!line) {
      const buckets = new Array<number>(BUCKET_LIMITS_MS.length + 1).fill(0);
      line = { route, status, requests: 0, total_ms: 0, buckets };
      this.#lines.set(key, line);
    }
    const slot = BUCKET_LIMITS_MS.findIndex((limit) => ms <= limit);
    line.requests++;
    line.total_ms += Math.round(ms);
    line.buckets[slot === -1 ? BUCKET_LIMITS_MS.length : slot]!++;
  }

  // Saves the counts since the last time as new rows. If the database is down, the counts go
  // back in and are saved later, in one bigger step.
  async save(service: string): Promise<void> {
    if (this.#lines.size === 0) return;
    const saving = this.#lines;
    this.#lines = new Map(); // Requests that finish while we save count for the next round.
    try {
      await pool.query(
        `INSERT INTO ops.request_counts (service, route, status, requests, total_ms, buckets)
         SELECT $1, route, status, requests, total_ms, buckets
         FROM jsonb_to_recordset($2::jsonb) AS line(
           route text, status integer, requests integer, total_ms bigint, buckets integer[])`,
        [service, JSON.stringify([...saving.values()])],
      );
    } catch (error) {
      this.#putBack(saving);
      throw error;
    }
  }

  #putBack(lines: Map<string, Line>): void {
    for (const [key, old] of lines) {
      const line = this.#lines.get(key);
      if (!line) {
        this.#lines.set(key, old);
        continue;
      }
      line.requests += old.requests;
      line.total_ms += old.total_ms;
      old.buckets.forEach((count, i) => (line.buckets[i]! += count));
    }
  }
}

// Measures a service. Saving starts when the service opens its port, so tests that call the
// app directly save nothing.
export function measureRequests(app: FastifyInstance, service: string): void {
  const counter = new RequestCounter();

  app.addHook("onResponse", async (request, reply) => {
    if (request.url === "/health") return;
    // The route pattern ("/api/orders/:id"), not the address, or every order would get a row.
    const route = `${request.method} ${request.routeOptions.url ?? "(unknown)"}`;
    // Includes the time a request waited at the gateway, because the buyer waited too.
    counter.add(route, reply.statusCode, Math.max(Date.now() - arrivedAt(request), reply.elapsedTime));
  });

  let stop = async () => {};
  app.addHook("onListen", async () => {
    stop = repeat(
      "Saving metrics",
      app.log,
      async () => {
        await counter.save(service);
        await saveLogs(); // The kept log lines go along, at the same pace.
        return false;
      },
      SAVE_EVERY_MS,
    );
  });
  app.addHook("onClose", async () => {
    await stop();
    await counter
      .save(service)
      .then(saveLogs)
      .catch((error) => app.log.error(error, "Last metrics not saved"));
  });
}
