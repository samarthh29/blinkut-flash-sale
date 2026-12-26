import type { FastifyBaseLogger } from "fastify";
import { withCorrelationId } from "../shared/correlation.ts";
import { pool } from "../shared/db.ts";
import type { Event } from "../shared/outbox.ts";

const rupees = (paise: unknown) => `Rs ${(Number(paise) / 100).toFixed(2)}`;

// What the buyer reads, for each kind of order event.
const MESSAGES: Record<string, (data: Event["data"]) => string> = {
  OrderConfirmed: (order) =>
    `Your order is confirmed: ${order.qty} x ${order.product_id} for ${rupees(order.total_paise)}.`,
  OrderFailed: () => "Your payment did not go through, so your order was cancelled.",
  OrderRefunded: (order) =>
    `Your payment came after your hold had ended. We are refunding ${rupees(order.total_paise)}.`,
};

// Saves one message per event, and returns how many were new.
//
// An event can arrive twice. The catalog can simply apply it again, but a buyer must not get
// the same message twice. So the event ID is the primary key, and a repeat adds nothing.
//
// Saving is also the delivery here: buyers read messages in the app. A real SMS provider would
// need the event ID too, so that it can ignore repeats on its side.
export async function notifyBuyers(events: Event[], log: FastifyBaseLogger): Promise<number> {
  const messages = events.flatMap((event) => {
    const write = MESSAGES[event.type];
    if (!write) return []; // An event we do not send messages for.
    const { user_id, order_id } = event.data;
    const { event_id, type, occurred_at } = event;
    return [{ event_id, user_id, order_id, type, message: write(event.data), occurred_at }];
  });
  if (messages.length === 0) return 0;

  const added = await pool.query<{ event_id: string }>(
    `INSERT INTO notification.notifications (event_id, user_id, order_id, type, message, created_at)
     SELECT * FROM jsonb_to_recordset($1::jsonb) AS m(
       event_id text, user_id text, order_id uuid, type text, message text, occurred_at timestamptz)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [JSON.stringify(messages)],
  );

  // One line per message, under the ID of the purchase it belongs to.
  const isNew = new Set(added.rows.map((row) => row.event_id));
  for (const { event_id, type, data } of events) {
    if (!isNew.delete(event_id)) continue;
    const write = () => log.info({ order_id: data.order_id, type }, "Buyer notified");
    data.correlation_id ? withCorrelationId(String(data.correlation_id), write) : write();
  }
  return added.rowCount ?? 0;
}
