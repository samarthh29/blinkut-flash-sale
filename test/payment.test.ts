import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildApp as buildCheckout } from "../src/checkout/app.ts";
import { type Clients, createClients } from "../src/checkout/clients.ts";
import { runWorker } from "../src/checkout/saga.ts";
import { buildApp as buildInventory } from "../src/inventory/app.ts";
import { sweepExpired } from "../src/inventory/sweeper.ts";
import { buildApp as buildPayment } from "../src/payment/app.ts";
import { pool } from "../src/shared/db.ts";
import { signWebhook } from "../src/shared/webhookSignature.ts";
import { deleteTestData, newTestIds, readStock } from "./helpers.ts";

const NOWHERE = "http://127.0.0.1:1";
const { store_id, product_id } = newTestIds();
const inventory = buildInventory({ evalEnabled: true, logger: false });
const paymentOptions = { webhookUrl: "", delayMs: 50, failureRate: 0, logger: false };
const payment = buildPayment(paymentOptions);

let checkout: ReturnType<typeof buildCheckout>;
let clients: Clients;
let inventoryUrl: string;
let token: string;
let refunds: string[]; // Order IDs checkout asked the provider to refund.

before(async () => {
  inventoryUrl = await inventory.listen({ host: "127.0.0.1", port: 0 });
  const paymentUrl = await payment.listen({ host: "127.0.0.1", port: 0 });
  const real = createClients(inventoryUrl, paymentUrl);
  clients = {
    ...real,
    refund: async (orderId) => {
      await real.refund(orderId);
      refunds.push(orderId);
    },
  };
  checkout = buildCheckout({ clients, logger: false });
  const checkoutUrl = await checkout.listen({ host: "127.0.0.1", port: 0 });
  paymentOptions.webhookUrl = `${checkoutUrl}/api/payments/webhook`;
});

beforeEach(async () => {
  refunds = [];
  paymentOptions.failureRate = 0;
  await pool.query("DELETE FROM checkout.orders WHERE store_id = $1", [store_id]);
  const response = await inventory.inject({
    method: "POST",
    url: "/api/eval/setup",
    body: { store_id, product_id, stock: 10, users: 1 },
  });
  token = response.json().users[0].token;
});

after(async () => {
  await payment.close();
  await checkout.close();
  await inventory.close();
  await pool.query("DELETE FROM checkout.orders WHERE store_id = $1", [store_id]);
  await deleteTestData(store_id, product_id);
  await pool.end();
});

// Holds 1 unit and checks out. mock "none" keeps our own provider silent,
// so the test decides which webhooks arrive.
async function buy(mock?: "fail" | "none") {
  const auth = { authorization: `Bearer ${token}` };
  const held = await inventory.inject({
    method: "POST", url: "/api/cart/reserve", headers: auth,
    body: { store_id, product_id, qty: 1 },
  });
  const reservationId: string = held.json().reservation_id;
  const response = await checkout.inject({
    method: "POST", url: "/api/checkout",
    headers: { ...auth, "idempotency-key": randomUUID(), ...(mock && { "x-mock-payment": mock }) },
    body: { reservation_id: reservationId },
  });
  assert.equal(response.statusCode, 200);
  return { id: response.json().id as string, reservationId };
}

function send(body: object | string, signature?: string, app = checkout) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return app.inject({
    method: "POST", url: "/api/payments/webhook",
    headers: { "content-type": "application/json", "x-signature": signature ?? signWebhook(raw) },
    body: raw,
  });
}

async function status(id: string): Promise<string> {
  const response = await checkout.inject({
    url: `/api/orders/${id}`, headers: { authorization: `Bearer ${token}` },
  });
  return response.json().status;
}

async function waitForStatus(id: string, wanted: string) {
  for (let i = 0; i < 100 && (await status(id)) !== wanted; i++) await sleep(30);
  assert.equal(await status(id), wanted);
}

const work = () => runWorker(clients, 60, checkout.log);
const makeOld = (id: string) =>
  pool.query("UPDATE checkout.orders SET created_at = now() - interval '2 minutes' WHERE id = $1", [id]);

async function expireHold(reservationId: string) {
  await pool.query("UPDATE inventory.reservations SET expires_at = now() - interval '1 second' WHERE id = $1", [reservationId]);
  await sweepExpired();
}

const stockIs = async (available: number, reserved: number, sold: number) =>
  assert.deepEqual(await readStock(store_id, product_id), { total: 10, available, reserved, sold });

test("our provider confirms an order by itself", async () => {
  const { id } = await buy();
  await waitForStatus(id, "CONFIRMED");
  await stockIs(9, 0, 1);
});

test("a failed payment fails the order and gives the unit back", async () => {
  const forced = await buy("fail");
  await waitForStatus(forced.id, "FAILED");
  paymentOptions.failureRate = 1;
  const unlucky = await buy();
  await waitForStatus(unlucky.id, "FAILED");
  await stockIs(10, 0, 0);
});

test("an outside webhook confirms an order, even with extra spaces in the body", async () => {
  const { id } = await buy("none");
  const response = await send(`{ "id": "evt_1",  "type": "payment.succeeded", "data": { "orderId": "${id}" } }`);
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "CONFIRMED");
  await stockIs(9, 0, 1);
});

test("repeats confirm once: same event, no event ID, and ours plus theirs together", async () => {
  const { id } = await buy(); // Our provider sends one too.
  const replies = await Promise.all([
    ...Array.from({ length: 10 }, () => send({ event_id: "evt_same", order_id: id, status: "paid" })),
    ...Array.from({ length: 10 }, () => send({ order_id: id, status: "paid" })),
    ...Array.from({ length: 10 }, (_, i) => send({ event_id: `evt_${i}`, order_id: id, status: "paid" })),
  ]);
  assert.deepEqual([...new Set(replies.map((reply) => reply.statusCode))], [200]);
  await sleep(200); // Lets our provider's webhook arrive as well.
  assert.equal(await status(id), "CONFIRMED");
  assert.deepEqual(refunds, []);
  await stockIs(9, 0, 1);
});

test("a late failure cannot undo a confirmed order", async () => {
  const { id } = await buy("none");
  await send({ order_id: id, status: "paid" });
  assert.equal((await send({ order_id: id, status: "failed" })).statusCode, 200);
  assert.equal(await status(id), "CONFIRMED");
  await stockIs(9, 0, 1);
});

test("unclear webhooks get 400 and change nothing", async () => {
  const { id } = await buy("none");
  for (const body of [{ order_id: id, status: "pending" }, { order_id: id }, "not json", ""]) {
    assert.equal((await send(body)).statusCode, 400);
  }
  assert.equal((await send({ order_id: randomUUID(), status: "paid" })).statusCode, 404);
  assert.equal((await send({ order_id: "42", status: "paid" })).statusCode, 404);
  assert.equal(await status(id), "PENDING_PAYMENT");
  await stockIs(9, 1, 0);
});

test("wrong, old or missing signatures get 401 and change nothing", async () => {
  const { id } = await buy("none");
  const body = JSON.stringify({ order_id: id, status: "paid" });
  const now = Math.floor(Date.now() / 1000);
  const good = signWebhook(body);
  const newTimeOldSignature = good.replace(/t=\d+/, `t=${now + 1}`);

  for (const signature of ["", "nonsense", "t=1,v1=ab", signWebhook(body + " "),
    newTimeOldSignature, signWebhook(body, now - 301), signWebhook(body, now + 330)]) {
    assert.equal((await send(body, signature)).statusCode, 401, signature);
  }
  assert.equal(await status(id), "PENDING_PAYMENT");
  assert.equal((await send(body, signWebhook(body, now - 200))).statusCode, 200);
});

test("with no payment result in time, the order fails and the unit goes back", async () => {
  const { id } = await buy("none");
  await work();
  assert.equal(await status(id), "PENDING_PAYMENT"); // Not late yet.
  await makeOld(id);
  await work();
  assert.equal(await status(id), "FAILED");
  await stockIs(10, 0, 0);
});

test("paid after the hold expired: refunded once, never sold", async () => {
  const { id, reservationId } = await buy("none");
  await expireHold(reservationId);
  await Promise.all([send({ order_id: id, status: "paid" }), send({ order_id: id, status: "paid" })]);
  await send({ order_id: id, status: "paid" });
  assert.equal(await status(id), "REFUNDED");
  assert.ok(refunds.every((orderId) => orderId === id) && refunds.length > 0);
  await stockIs(10, 0, 0);
});

test("paid after the order already failed: refunded", async () => {
  const { id } = await buy("none");
  await send({ event_id: "pay_1", order_id: id, status: "failed" });
  assert.equal(await status(id), "FAILED");
  await send({ event_id: "pay_1", order_id: id, status: "paid" });
  assert.equal(await status(id), "REFUNDED");
  await stockIs(10, 0, 0);
});

test("payment and timeout at the same moment: sold or refunded, never both", async () => {
  const orders = await Promise.all(Array.from({ length: 10 }, () => buy("none")));
  await Promise.all(orders.map(({ id }) => makeOld(id)));
  await Promise.all([
    work(), work(),
    ...orders.map(({ id }) => send({ order_id: id, status: "paid" })),
  ]);
  await work(); // Finishes anything the race left open.

  const results = await Promise.all(orders.map(({ id }) => status(id)));
  const sold = results.filter((result) => result === "CONFIRMED").length;
  assert.equal(results.filter((result) => result === "REFUNDED").length, 10 - sold);
  await stockIs(10 - sold, 0, sold);
});

test("if inventory is down when the payment arrives, the worker finishes the order later", async () => {
  const { id } = await buy("none");
  const cutOff = buildCheckout({ clients: createClients(NOWHERE, NOWHERE), logger: false });
  const response = await send({ order_id: id, status: "paid" }, undefined, cutOff);
  await cutOff.close();
  assert.equal(response.statusCode, 200);
  assert.equal(await status(id), "PENDING_PAYMENT");
  await work();
  assert.equal(await status(id), "CONFIRMED");
});

test("if the payment request never got through, the worker sends it again", async (t) => {
  const { id } = await buy("none");
  // Checkout sends its request in the background. Wait for it before erasing the record of it.
  const wasRequested = async () =>
    (await pool.query("SELECT 1 FROM checkout.orders WHERE id = $1 AND payment_requested_at IS NOT NULL", [id])).rowCount === 1;
  for (let i = 0; i < 100 && !(await wasRequested()); i++) await sleep(20);
  assert.ok(await wasRequested());
  await pool.query(
    `UPDATE checkout.orders SET mock_payment = NULL, payment_requested_at = NULL,
       created_at = now() - interval '20 seconds' WHERE id = $1`, [id]);
  // A new provider that has not seen this order.
  const fresh = buildPayment(paymentOptions);
  t.after(() => fresh.close());
  const freshUrl = await fresh.listen({ host: "127.0.0.1", port: 0 });
  await runWorker(createClients(inventoryUrl, freshUrl), 60, checkout.log);
  await waitForStatus(id, "CONFIRMED");
});

test("asking the provider twice charges once", async (t) => {
  const { id } = await buy("none");
  let webhooks = 0;
  const counter = buildCheckout({ clients, logger: false });
  counter.addHook("onRequest", async () => { webhooks++; });
  const provider = buildPayment({
    ...paymentOptions,
    webhookUrl: `${await counter.listen({ host: "127.0.0.1", port: 0 })}/api/payments/webhook`,
  });
  t.after(() => Promise.all([provider.close(), counter.close()]));
  const providerClients = createClients(inventoryUrl, await provider.listen({ host: "127.0.0.1", port: 0 }));
  await Promise.all([1, 2, 3].map(() => providerClients.requestPayment(id, 10_000, null)));
  await waitForStatus(id, "CONFIRMED");
  await sleep(150);
  assert.equal(webhooks, 1);
});

test("each final status saves one event for the buyer", async () => {
  const { id, reservationId } = await buy("none");
  const events = async () =>
    (await pool.query("SELECT type, data FROM checkout.outbox WHERE data->>'order_id' = $1 ORDER BY id", [id])).rows;
  assert.deepEqual(await events(), []); // Still waiting for the payment.

  await send({ order_id: id, status: "failed" });
  await send({ order_id: id, status: "failed" });
  assert.deepEqual((await events()).map((event) => event.type), ["OrderFailed"]);

  await expireHold(reservationId);
  await send({ order_id: id, status: "paid" }); // Too late, so it is refunded.
  await send({ order_id: id, status: "paid" });
  const saved = await events();
  assert.deepEqual(saved.map((event) => event.type), ["OrderFailed", "OrderRefunded"]);
  assert.equal(saved[1].data.total_paise, 10_000);
});
