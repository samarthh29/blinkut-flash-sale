// The checkout saga. One purchase touches three services, and there is no single transaction
// across them. So it runs as small steps, and each step can be undone or safely repeated:
//
//   hold units -> save order -> ask for payment -> payment result -> finish the order
//
//   paid, and the hold is still there     confirm the hold         order CONFIRMED
//   payment failed or took too long       release the hold         order FAILED
//   paid, but the hold had already ended  refund the money         order REFUNDED
//
// The payment result is saved first and acted on second. If anything stops in between,
// the worker below finds the unfinished order and carries on.
import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { correlationId, withCorrelationId } from "../shared/correlation.ts";
import { inTransaction, pool } from "../shared/db.ts";
import { repeat } from "../shared/repeat.ts";
import type { Clients } from "./clients.ts";
import type { OrderStatus } from "./orders.ts";
import type { Outcome, PaymentEvent } from "./webhookFormat.ts";

const BATCH_SIZE = 50;
const RESEND_AFTER_SECONDS = 10;

interface OrderState {
  status: OrderStatus;
  payment_status: Outcome | "TIMED_OUT" | null;
  reservation_id: string;
  correlation_id: string | null;
}

// The webhook and the worker run long after the checkout request. This makes their work show up
// in the logs under the ID of that first request.
function asPartOf<T>(order: { correlation_id: string | null }, work: () => T): T {
  return withCorrelationId(order.correlation_id ?? correlationId() ?? randomUUID(), work);
}

// Asks the provider to charge for an order. Safe to repeat: it charges once per order ID.
export async function requestPayment(clients: Clients, orderId: string): Promise<void> {
  const result = await pool.query<{
    amount: number;
    mock_payment: string | null;
    correlation_id: string | null;
  }>(
    `SELECT total_paise::float8 AS amount, mock_payment, correlation_id
     FROM checkout.orders WHERE id = $1`,
    [orderId],
  );
  const order = result.rows[0];
  if (!order) return;
  await asPartOf(order, () =>
    clients.requestPayment(orderId, order.amount, order.mock_payment),
  );
  await pool.query("UPDATE checkout.orders SET payment_requested_at = now() WHERE id = $1", [orderId]);
}

// Saves what a webhook told us. Returns "unknown order" if we have no such order.
export async function recordPayment(
  event: PaymentEvent,
): Promise<"saved" | "repeat" | "unknown order"> {
  return inTransaction(async (db) => {
    // FOR UPDATE locks the order, so webhooks for the same order take turns.
    const order = await db.query("SELECT 1 FROM checkout.orders WHERE id = $1 FOR UPDATE", [
      event.orderId,
    ]);
    if (order.rowCount === 0) return "unknown order";

    if (event.eventId) {
      const added = await db.query(
        `INSERT INTO checkout.payment_events (order_id, event_id, outcome)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [event.orderId, event.eventId, event.outcome],
      );
      if (added.rowCount === 0) return "repeat";
    }

    // "Paid" always counts, even after a failure or a timeout, because the money was taken.
    // "Failed" only counts if we know nothing yet, so it can never undo a payment.
    // This also makes repeats harmless when the sender gives no event ID.
    const changed = await db.query(
      `UPDATE checkout.orders SET payment_status = $2
       WHERE id = $1 AND CASE $2
         WHEN 'SUCCEEDED' THEN payment_status IS DISTINCT FROM 'SUCCEEDED'
         ELSE payment_status IS NULL
       END`,
      [event.orderId, event.outcome],
    );
    return changed.rowCount === 1 ? "saved" : "repeat";
  });
}

// Moves an order to its final status, based on the saved payment result.
// Safe to call any number of times, also at the same moment: inventory lets a hold end only
// one way, the provider refunds an order only once, and finished orders are left alone.
export async function finishOrder(
  clients: Clients,
  orderId: string,
  log: FastifyBaseLogger,
): Promise<OrderStatus> {
  const order = await readState(orderId);
  return asPartOf(order, async () => {
    await takeLastStep(clients, orderId, order);
    const { status, payment_status } = await readState(orderId);
    if (status !== order.status) log.info({ order_id: orderId, status, payment_status }, "Order finished");
    return status;
  });
}

async function takeLastStep(clients: Clients, orderId: string, order: OrderState): Promise<void> {
  const { status, payment_status, reservation_id } = order;

  if (payment_status === "SUCCEEDED" && (status === "PENDING_PAYMENT" || status === "FAILED")) {
    if (await clients.confirmHold(reservation_id)) {
      await setStatus(orderId, "CONFIRMED", payment_status);
    } else {
      await clients.refund(orderId);
      await setStatus(orderId, "REFUNDED", payment_status);
    }
  } else if (payment_status && payment_status !== "SUCCEEDED" && status === "PENDING_PAYMENT") {
    if (await clients.releaseHold(reservation_id)) {
      await setStatus(orderId, "FAILED", payment_status);
    }
  }
}

async function readState(orderId: string): Promise<OrderState> {
  const result = await pool.query<OrderState>(
    `SELECT status, payment_status, reservation_id, correlation_id
     FROM checkout.orders WHERE id = $1`,
    [orderId],
  );
  if (!result.rows[0]) throw new Error(`Order ${orderId} not found`);
  return result.rows[0];
}

// Changes nothing if the order is already finished, or if the payment result changed
// while we were working. In that case whoever changed it finishes the order.
async function setStatus(orderId: string, status: OrderStatus, decidedOn: string): Promise<void> {
  await pool.query(
    `UPDATE checkout.orders SET status = $2
     WHERE id = $1 AND payment_status = $3 AND status IN ('PENDING_PAYMENT', 'FAILED')`,
    [orderId, status, decidedOn],
  );
}

// Finds orders that are stuck and gets them moving. Returns true if there may be more.
export async function runWorker(
  clients: Clients,
  timeoutSeconds: number,
  log: FastifyBaseLogger,
): Promise<boolean> {
  // 1. No payment result for too long: stop waiting.
  await pool.query(
    `UPDATE checkout.orders SET payment_status = 'TIMED_OUT'
     WHERE status = 'PENDING_PAYMENT' AND payment_status IS NULL
       AND created_at < now() - make_interval(secs => $1)`,
    [timeoutSeconds],
  );

  // 2. The payment request never reached the provider: send it again.
  const unsent = await pool.query<{ id: string }>(
    `SELECT id FROM checkout.orders
     WHERE status = 'PENDING_PAYMENT' AND payment_status IS NULL AND payment_requested_at IS NULL
       AND created_at < now() - make_interval(secs => $1)
     ORDER BY created_at LIMIT $2`,
    [RESEND_AFTER_SECONDS, BATCH_SIZE],
  );

  // 3. The result is known but the order is not finished. The condition matches the index.
  const unfinished = await pool.query<{ id: string }>(
    `SELECT id FROM checkout.orders
     WHERE (status = 'PENDING_PAYMENT' OR (status = 'FAILED' AND payment_status = 'SUCCEEDED'))
       AND payment_status IS NOT NULL
     ORDER BY created_at LIMIT $1`,
    [BATCH_SIZE],
  );

  // allSettled: one order that cannot be finished yet does not hold up the others.
  const results = await Promise.allSettled([
    ...unsent.rows.map(({ id }) => requestPayment(clients, id)),
    ...unfinished.rows.map(({ id }) => finishOrder(clients, id, log)),
  ]);
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length > 0) {
    log.warn({ count: failed.length, example: failed[0]!.reason }, "Orders to retry");
    return false; // Something is down, so pause before trying again.
  }
  return unfinished.rows.length === BATCH_SIZE;
}

export function startWorker(clients: Clients, timeoutSeconds: number, log: FastifyBaseLogger) {
  return repeat("Checkout worker", log, () => runWorker(clients, timeoutSeconds, log));
}
