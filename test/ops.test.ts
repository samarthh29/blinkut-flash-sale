import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { buildApp } from "../src/ops/app.ts";
import { percentile, readMetrics } from "../src/ops/readMetrics.ts";
import { pool } from "../src/shared/db.ts";

const app = buildApp({ logger: false });
const service = `test-${randomUUID()}`;
// A quiet hour long ago, so other tests cannot add to it.
const start = new Date("2001-01-01T20:00:00Z");
const minute = (n: number) => new Date(start.getTime() + n * 60_000);

after(async () => {
  await pool.query("DELETE FROM ops.request_counts WHERE service = $1", [service]);
  await app.close();
  await pool.end();
});

const save = (at: Date, route: string, status: number, requests: number, bucket: number) => {
  const buckets = Array.from({ length: 12 }, (_, i) => (i === bucket ? requests : 0));
  return pool.query(
    `INSERT INTO ops.request_counts (saved_at, service, route, status, requests, total_ms, buckets)
     VALUES ($1, $2, $3, $4, $5, 0, $6)`,
    [at, service, route, status, requests, buckets],
  );
};

test("adds up rows from several copies, and counts a request from outside once", async () => {
  await save(minute(3), "POST /api/checkout", 200, 60, 0);
  await save(minute(3), "POST /api/checkout", 200, 30, 0); // Another copy of the service.
  await save(minute(3), "POST /api/checkout", 500, 10, 5);
  await save(minute(4), "POST /api/cart/reserve", 409, 5, 0);
  await save(minute(4), "POST /api/cart/reserve", 429, 7, 0);
  await save(minute(4), "POST /internal/reservations/:id/confirm", 200, 90, 0);
  await save(minute(10), "POST /api/checkout", 500, 99, 0); // After the range.

  const { total, timeline, routes } = await readMetrics(start, minute(10), 60);
  assert.equal(total.requests, 112);
  assert.equal(total.errors, 10);
  assert.equal(total.conflicts, 5);
  assert.equal(total.too_busy, 7);

  assert.equal(timeline.length, 10); // Quiet minutes are there too.
  assert.deepEqual(timeline.map((point) => point.requests), [0, 0, 0, 100, 12, 0, 0, 0, 0, 0]);
  assert.equal(timeline[3]!.at, "2001-01-01T20:03:00.000Z");
  assert.equal(timeline[0]!.p95_ms, null);
  // 90 of 100 took up to 10 ms and 10 took 250 to 500 ms, so the p95 is halfway those.
  assert.equal(timeline[3]!.p95_ms, 375);

  assert.deepEqual(routes.map((route) => [route.route, route.requests]), [
    ["POST /api/checkout", 100],
    ["POST /internal/reservations/:id/confirm", 90],
    ["POST /api/cart/reserve", 12],
  ]);
});

test("percentile handles no requests, one bucket, and answers slower than the last limit", () => {
  const buckets = (counts: Record<number, number>) =>
    Array.from({ length: 12 }, (_, i) => counts[i] ?? 0);
  assert.equal(percentile(buckets({}), 0.95), null);
  assert.equal(percentile(buckets({ 0: 10 }), 0.5), 5);
  assert.equal(percentile(buckets({ 11: 3 }), 0.95), 30_000);
});

test("serves the page and only the offered time ranges", async () => {
  const page = await app.inject("/dashboard");
  assert.match(String(page.headers["content-type"]), /text\/html/);
  assert.match(page.body, /live numbers/);
  const metrics = await app.inject("/api/ops/metrics?minutes=60");
  assert.equal(metrics.statusCode, 200);
  assert.equal(metrics.json().step_seconds, 60);
  assert.equal((await app.inject("/api/ops/metrics?minutes=999999")).statusCode, 400);
});
