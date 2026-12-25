import assert from "node:assert/strict";
import { test } from "node:test";
import { readPaymentEvent } from "../src/checkout/webhookFormat.ts";

const PAID = { orderId: "o1", eventId: "e1", outcome: "SUCCEEDED" };

test("reads the common field names, at the top level or inside data", () => {
  const bodies = [
    { event_id: "e1", order_id: "o1", status: "succeeded" }, // Our own format.
    { id: "e1", orderId: "o1", status: "PAID" },
    { eventId: "e1", order_id: "o1", type: "payment.succeeded" },
    { id: "e1", type: "payment.succeeded", data: { order_id: "o1" } },
    { id: "e1", type: "payment.updated", data: { orderId: "o1", status: "success" } },
    { data: { id: "e1", order_id: "o1", status: "captured" } },
    // The top-level ID names the event. The one inside data names the payment.
    { id: "e1", data: { id: "pay_9", order_id: "o1", status: "completed" } },
  ];
  for (const body of bodies) assert.deepEqual(readPaymentEvent(body), PAID, JSON.stringify(body));
});

test("reads failures, number IDs and a missing event ID", () => {
  assert.deepEqual(readPaymentEvent({ id: 7, order_id: 42, status: "failed" }), {
    orderId: "42", eventId: "7", outcome: "FAILED",
  });
  assert.deepEqual(readPaymentEvent({ order_id: "o1", type: "payment_failed" }), {
    orderId: "o1", eventId: null, outcome: "FAILED",
  });
});

test("refuses anything unclear instead of guessing", () => {
  const unclear = [
    undefined, null, "paid", [], {},
    { status: "succeeded" }, // No order.
    { order_id: "o1" }, // No status.
    { order_id: "o1", status: "pending" },
    { order_id: "o1", status: "not_succeeded" },
    { order_id: "o1", status: "unpaid" },
    { order_id: "o1", status: true },
    { order_id: "o1", type: "refund.succeeded" },
    { order_id: "o1", status: "pending", type: "payment.succeeded" },
    { order_id: "o1", status: "succeeded", type: "payment.failed" },
  ];
  for (const body of unclear) {
    assert.ok("problem" in readPaymentEvent(body), JSON.stringify(body));
  }
});
