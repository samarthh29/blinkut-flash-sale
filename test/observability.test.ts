import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildApp as buildCheckout } from "../src/checkout/app.ts";
import { createClients } from "../src/checkout/clients.ts";
import { buildApp as buildInventory } from "../src/inventory/app.ts";
import { notifyBuyers } from "../src/notification/notify.ts";
import { buildApp as buildPayment } from "../src/payment/app.ts";
import { createApp } from "../src/shared/app.ts";
import { correlationId } from "../src/shared/correlation.ts";
import { pool } from "../src/shared/db.ts";
import { RequestCounter } from "../src/shared/metrics.ts";
import { deleteTestData, newTestIds } from "./helpers.ts";

const { store_id, product_id } = newTestIds();
const service = `test-${randomUUID()}`;
const inventory = buildInventory({ evalEnabled: true, logger: false });
const paymentOptions = { webhookUrl: "", delayMs: 50, failureRate: 0, logger: false };
const payment = buildPayment(paymentOptions);
let checkout: ReturnType<typeof buildCheckout>;
let token: string;
let orderId: string | undefined;

before(async () => {
  const listen = { host: "127.0.0.1", port: 0 };
  const clients = createClients(await inventory.listen(listen), await payment.listen(listen));
  checkout = buildCheckout({ clients, logger: false });
  paymentOptions.webhookUrl = `${await checkout.listen(listen)}/api/payments/webhook`;

  const setup = await inventory.inject({
    method: "POST", url: "/api/eval/setup", body: { store_id, product_id, stock: 10, users: 1 },
  });
  token = setup.json().users[0].token;
});

after(async () => {
  await Promise.all([payment.close(), checkout.close(), inventory.close()]);
  await pool.query("DELETE FROM ops.request_counts WHERE service = $1", [service]);
  if (orderId) {
    await pool.query("DELETE FROM notification.notifications WHERE order_id = $1", [orderId]);
  }
  await deleteTestData(store_id, product_id);
  await pool.end();
});

test("one ID follows a purchase through every service, up to the message", async (t) => {
  // Notes the ID that a real logger would add to each line.
  const lines: { service: string; id?: string; message: unknown; url?: string }[] = [];
  for (const [name, app] of Object.entries({ inventory, checkout, payment })) {
    t.mock.method(app.log, "info", (fields: { url?: string }, message: unknown) => {
      lines.push({ service: name, id: correlationId(), message, url: fields.url });
    });
  }
  const id = `purchase-${randomUUID()}`;
  const headers = { authorization: `Bearer ${token}`, "x-correlation-id": id };
  const held = await inventory.inject({
    method: "POST", url: "/api/cart/reserve", headers, body: { store_id, product_id, qty: 1 },
  });
  assert.equal(held.headers["x-correlation-id"], id);

  const order = await checkout.inject({
    method: "POST", url: "/api/checkout", headers: { ...headers, "idempotency-key": randomUUID() },
    body: { reservation_id: held.json().reservation_id },
  });
  orderId = order.json().id;

  const done = () => lines.some((line) => line.message === "Order finished");
  for (let i = 0; i < 100 && !done(); i++) await sleep(20);
  await sleep(50); // The last request lines are written after the answers are sent.

  const seen = lines.filter((line) => line.id === id).map((line) => line.url ?? line.message);
  const reservation = `/internal/reservations/${held.json().reservation_id}`;
  for (const step of [
    "/api/cart/reserve", reservation, "Order created", "/payments", "Webhook received",
    `${reservation}/confirm`, "Order finished", "/api/payments/webhook",
  ]) {
    assert.ok(seen.includes(step), `${step} is missing from ${JSON.stringify(lines)}`);
  }

  // The event carries the ID on to the notification service.
  const { rows } = await pool.query(
    `SELECT 'checkout-' || id AS event_id, type, data, created_at AS occurred_at
     FROM checkout.outbox WHERE data->>'order_id' = $1`,
    [orderId],
  );
  assert.equal(rows[0].data.correlation_id, id);
  let notified: string | undefined;
  const log = { info: () => (notified = correlationId()) } as unknown as typeof checkout.log;
  await notifyBuyers(rows, log);
  assert.equal(notified, id);
});

test("a failed checkout is logged with the status that the buyer got", async (t) => {
  const unreachable = createClients("http://127.0.0.1:1", "http://127.0.0.1:1");
  const broken = buildCheckout({ clients: unreachable, logger: false });
  t.after(() => broken.close());
  await broken.listen({ host: "127.0.0.1", port: 0 });
  for (const [app, wanted] of [[broken, 503], [checkout, 404]] as const) {
    const logged: number[] = [];
    t.mock.method(app.log, "info", (fields: { status: number }) => logged.push(fields.status));
    // Over a real connection: with inject() the log line is written earlier, which hid a bug.
    const response = await fetch(`${app.listeningOrigin}/api/checkout`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID(),
        "content-type": "application/json",
      },
      body: JSON.stringify({ reservation_id: randomUUID() }),
    });
    assert.equal(response.status, wanted);
    await response.text();
    await sleep(50);
    assert.deepEqual(logged, [wanted]);
  }
});

test("strange IDs are replaced, and requests do not mix up their IDs", async () => {
  for (const bad of ["short", "has spaces in it", "x".repeat(65), 'quote"{}":injected']) {
    const response = await inventory.inject({ url: "/x", headers: { "x-correlation-id": bad } });
    assert.match(String(response.headers["x-correlation-id"]), /^[0-9a-f-]{36}$/);
  }
  const ids = Array.from({ length: 50 }, () => randomUUID());
  const answers = await Promise.all(
    ids.map((id) => inventory.inject({ url: "/x", headers: { "x-correlation-id": id } })),
  );
  assert.deepEqual(answers.map((answer) => answer.headers["x-correlation-id"]), ids);
});

test("an unexpected error is logged with its ID, and the buyer sees no details", async (t) => {
  const app = createApp("test", { logger: false });
  app.get("/broken", async () => {
    throw new Error("password of the database is wrong");
  });
  const logged: { id?: string; text: string }[] = [];
  t.mock.method(app.log, "error", (error: Error) => {
    logged.push({ id: correlationId(), text: error.message });
  });
  const id = randomUUID();
  const response = await app.inject({ url: "/broken", headers: { "x-correlation-id": id } });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), { error: "Something went wrong", correlation_id: id });
  assert.deepEqual(logged, [{ id, text: "password of the database is wrong" }]);
});

const saved = async () => {
  const { rows } = await pool.query(
    `SELECT route, status, sum(requests)::int AS requests, sum(total_ms)::int AS total_ms
     FROM ops.request_counts WHERE service = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    [service],
  );
  return rows;
};

test("counts are saved per route and status, and nothing is counted twice", async () => {
  const counter = new RequestCounter();
  counter.add("GET /a", 200, 8);
  counter.add("GET /a", 200, 40);
  counter.add("GET /a", 500, 99_999);
  await counter.save(service);
  await counter.save(service); // Nothing new, so this adds nothing.
  counter.add("GET /a", 200, 2);
  await counter.save(service);
  assert.deepEqual(await saved(), [
    { route: "GET /a", status: 200, requests: 3, total_ms: 50 },
    { route: "GET /a", status: 500, requests: 1, total_ms: 99_999 },
  ]);
  const { rows } = await pool.query(
    "SELECT buckets FROM ops.request_counts WHERE service = $1 AND status = 500", [service]);
  assert.deepEqual(rows[0].buckets, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
});

test("if saving fails, the counts are kept for the next time", async (t) => {
  const counter = new RequestCounter();
  counter.add("GET /b", 200, 5);
  const broken = t.mock.method(pool, "query", async () => {
    counter.add("GET /b", 200, 7); // A request that finishes while we are saving.
    throw new Error("database is down");
  });
  await assert.rejects(counter.save(service));
  broken.mock.restore();
  await counter.save(service);
  assert.deepEqual((await saved()).filter((row) => row.route === "GET /b"), [
    { route: "GET /b", status: 200, requests: 2, total_ms: 12 },
  ]);
});
