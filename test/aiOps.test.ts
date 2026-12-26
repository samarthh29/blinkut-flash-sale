import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { buildApp } from "../src/ops/app.ts";
import { indiaTime, parseTime } from "../src/ops/time.ts";
import { createApp } from "../src/shared/app.ts";
import { withCorrelationId } from "../src/shared/correlation.ts";
import { pool } from "../src/shared/db.ts";
import { describe, keepIfImportant, putBack, takeLines } from "../src/shared/logBuffer.ts";
import { saveLogs } from "../src/shared/savedLogs.ts";

const app = buildApp({ logger: false });
const client = new Client({ name: "test", version: "1.0.0" });
const service = `test-${randomUUID()}`;
const orderId = randomUUID();
const correlation = `purchase-${randomUUID()}`;

before(async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`)));
});

after(async () => {
  await client.close();
  await app.close();
  await pool.query("DELETE FROM ops.logs WHERE service = $1", [service]);
  await pool.query("DELETE FROM ops.request_counts WHERE service = $1", [service]);
  await pool.end();
});

async function ask(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as { type: string; text: string }[];
  return { failed: result.isError === true, text: content!.text };
}

test("keeps only the important lines, and only fields we wrote ourselves", () => {
  takeLines();
  const keep = (level: number, ...args: unknown[]) => keepIfImportant(service, level, args);
  keep(30, { route: "/api/cart/reserve", status: 200, ms: 4 }, "request");
  keep(30, "Something ordinary");
  assert.equal(takeLines().length, 0);

  keep(30, { url: "/x?token=secret", route: "/x", status: 503, ms: 9 }, "request");
  keep(30, { order_id: orderId, status: "CONFIRMED" }, "Order finished");
  keep(40, "A warning");
  const [failed, order, warning] = takeLines();
  assert.deepEqual(failed!.data, { route: "/x", status: 503, ms: 9 });
  assert.equal(order!.data.order_id, orderId);
  assert.equal(warning!.level, "warn");
});

test("describes an error with its cause, but without addresses, users or IDs", () => {
  const cause = new Error("connect ECONNREFUSED 10.1.2.3:5432");
  const text = describe(new Error(`POST /internal/reservations/${randomUUID()}/confirm failed`, { cause }));
  assert.equal(text, "POST /internal/reservations/<id>/confirm failed: connect ECONNREFUSED <hidden>");
  const login = describe(new Error('password failed for user "neondb_owner" at postgres://a:b@db.example.com/x'));
  assert.doesNotMatch(login, /neondb|example|a:b/);
});

test("a long outage cannot fill the memory, and the first lines survive", () => {
  takeLines();
  for (let i = 0; i < 700; i++) keepIfImportant(service, 50, [`line ${i}`]);
  const taken = takeLines();
  assert.equal(taken.length, 501); // 500 lines and one that says how many are missing.
  assert.deepEqual(taken.at(-1)!.data, { count: 200 });
  keepIfImportant(service, 50, ["newer"]);
  putBack(taken);
  const again = takeLines();
  assert.equal(again[0]!.message, "line 0");
  assert.equal(again.length, 501);
});

test("a real logger's lines are kept with the ID of the request", async () => {
  takeLines();
  // Writes real log lines, so this checks the hook inside the logger too.
  const other = createApp(service, { logger: true });
  other.get("/broken", async () => {
    throw new Error("disk full");
  });
  await other.inject({ url: "/broken", headers: { "x-correlation-id": correlation } });
  await other.close();
  const mine = takeLines().filter((line) => line.service === service);
  assert.deepEqual(mine.map((line) => [line.message, line.error, line.correlation_id]), [
    ["Unexpected error", "disk full", correlation],
    ["request", undefined, correlation],
  ]);
});

test("shows that we were slow when another service stops waiting", async () => {
  takeLines();
  const slow = createApp(service, { logger: true });
  slow.get("/internal/slow", () => sleep(400).then(() => "late"));
  const address = await slow.listen({ host: "127.0.0.1", port: 0 });
  await assert.rejects(fetch(`${address}/internal/slow`, { signal: AbortSignal.timeout(100) }));
  await sleep(100);
  await slow.close();
  const messages = takeLines().filter((line) => line.service === service).map((line) => line.message);
  assert.deepEqual(messages, ["Service started", "Caller stopped waiting for our answer"]);
});

test("reads times the way people write them, in India time", () => {
  const now = new Date("2026-12-26T15:00:00Z"); // 20:30 in India.
  assert.equal(parseTime("20:03", now).toISOString(), "2026-12-26T14:33:00.000Z");
  assert.equal(parseTime("21:00", now).toISOString(), "2026-12-25T15:30:00.000Z"); // Yesterday.
  assert.equal(parseTime("9:05", now).toISOString(), "2026-12-26T03:35:00.000Z");
  assert.equal(parseTime("2026-12-24 20:03", now).toISOString(), "2026-12-24T14:33:00.000Z");
  assert.equal(parseTime("2026-12-24T20:03:00Z", now).toISOString(), "2026-12-24T20:03:00.000Z");
  assert.equal(indiaTime(now), "2026-12-26 20:30:00");
  assert.throws(() => parseTime("yesterday evening", now), /Cannot read the time/);
});

test("an AI can list the tools, and all of them only read", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "follow_request", "get_metrics", "investigate", "search_logs",
  ]);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint));
});

test("investigate puts the spike next to the logs that explain it", async () => {
  // 20:03 in India on a day long ago, so nothing else is there.
  const spike = new Date("2002-02-02T14:33:00Z");
  const count = (at: Date, status: number, requests: number) =>
    pool.query(
      `INSERT INTO ops.request_counts (saved_at, service, route, status, requests, total_ms, buckets)
       VALUES ($1, $2, 'POST /api/checkout', $3, $4, 0, $5)`,
      [at, service, status, requests, [requests, ...Array(11).fill(0)]],
    );
  await count(new Date(spike.getTime() - 40 * 60_000), 200, 50);
  await count(spike, 503, 12);
  await count(spike, 200, 3);

  takeLines();
  withCorrelationId(correlation, () => {
    const cause = new Error("The operation was aborted due to timeout");
    for (let i = 0; i < 12; i++) {
      keepIfImportant(service, 50, [new Error("GET /internal failed", { cause }), "Could not reach inventory"]);
    }
    keepIfImportant(service, 30, [{ order_id: orderId, status: "FAILED" }, "Order finished"]);
  });
  await saveLogs();
  await pool.query("UPDATE ops.logs SET logged_at = $1 WHERE service = $2", [spike, service]);

  const { text } = await ask("investigate", { at: "2002-02-02 20:03" });
  const report = JSON.parse(text);
  assert.equal(report.worst_minute.at, "2002-02-02 20:03:00");
  assert.equal(report.worst_minute.errors, 12);
  assert.equal(report.routes[0].hour_before.requests, 50);
  const reason = report.logs.find((line: { level: string }) => line.level === "error");
  assert.equal(reason.lines, 12);
  assert.match(reason.error, /timeout/);
  assert.equal(reason.example_id, correlation);

  // From the group to the whole story, with either ID.
  for (const id of [correlation, orderId]) {
    const story = JSON.parse((await ask("follow_request", { id })).text);
    assert.equal(story.lines.length, 13);
  }
  const range = { from: "2002-02-02 20:00", to: "2002-02-02 20:10" };
  const found = JSON.parse((await ask("search_logs", { ...range, text: "INVENTORY", limit: 5 })).text);
  assert.equal(found.lines.length, 5);
  assert.equal(found.more, true);
  assert.equal(JSON.parse((await ask("get_metrics", range)).text).total.errors, 12);
});

test("explains a wrong question, and gives nothing away", async () => {
  const bad = await ask("investigate", { at: "last night" });
  assert.ok(bad.failed);
  assert.match(bad.text, /Use 20:03/);
  assert.ok((await ask("get_metrics", { from: "2026-01-01 00:00", to: "2026-02-01 00:00" })).failed);
});
