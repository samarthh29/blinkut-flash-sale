import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readUserId } from "../shared/auth.ts";
import { Gate, refuseLate, tooBusy, tryLater, UserLimiter } from "../shared/overload.ts";
import type { Clients } from "./clients.ts";
import { findOrder, findOrderByKey, insertOrder, type Order } from "./orders.ts";
import { requestPayment } from "./saga.ts";

type CheckoutRoute = {
  Body: { reservation_id: string };
  Headers: { "idempotency-key": string; "x-mock-payment"?: string };
};

const uuid = { type: "string", format: "uuid" };

const checkoutSchema = {
  body: { type: "object", required: ["reservation_id"], properties: { reservation_id: uuid } },
  headers: {
    type: "object",
    required: ["idempotency-key"],
    properties: { "idempotency-key": { type: "string", minLength: 1, maxLength: 255 },
      // For demos: makes the mock provider fail this payment, or never answer.
      "x-mock-payment": { type: "string", enum: ["fail", "none"] },
    },
  },
};

const orderSchema = {
  params: { type: "object", required: ["id"], properties: { id: uuid } },
};

// The key was used before. The same request gets the same order back.
// A different request with an old key is a bug in the client, so say so.
function replay(reply: FastifyReply, order: Order, reservationId: string) {
  if (order.reservation_id === reservationId) return order;
  return reply.code(422).send({ error: "Idempotency-Key was already used for another reservation" });
}

async function checkout(
  request: FastifyRequest<CheckoutRoute>,
  reply: FastifyReply,
  clients: Clients,
  userId: string,
) {
  const key = request.headers["idempotency-key"];
  const reservationId = request.body.reservation_id.toLowerCase();

  // 1. A repeated request ends here, even if the hold has ended since.
  const earlier = await findOrderByKey(userId, key);
  if (earlier) return replay(reply, earlier, reservationId);

  // 2. Ask inventory about the hold.
  let hold;
  try {
    hold = await clients.getHold(reservationId);
  } catch (error) {
    request.log.error(error, "Could not reach inventory");
    // Nothing was saved, so the client can safely try again with the same key.
    return reply.code(503).header("retry-after", "1").send({ error: "Please try again" });
  }
  // Someone else's hold gets the same answer as a missing one, so it reveals nothing.
  if (!hold || hold.user_id !== userId) {
    return reply.code(404).send({ error: "Reservation not found" });
  }

  // 3. Save the order, if the hold is still active.
  if (hold.status === "HELD") {
    const newOrder = {
      reservation_id: reservationId,
      store_id: hold.store_id,
      product_id: hold.product_id,
      qty: hold.qty,
      total_paise: hold.price_paise * hold.qty,
    };
    const mock = request.headers["x-mock-payment"] ?? null;
    const order = await insertOrder(userId, key, newOrder, mock);
    if (order) {
      request.log.info({ order_id: order.id, reservation_id: reservationId }, "Order created");
      // Not awaited: the buyer gets the order right away, and the result comes by webhook.
      // If this fails, the worker sends the request again.
      requestPayment(clients, order.id).catch((error) =>
        request.log.warn(error, "Could not request payment yet, the worker will retry"),
      );
      return order;
    }
  }

  // 4. No order was added. Either the same request got there just before us...
  const winner = await findOrderByKey(userId, key);
  if (winner) return replay(reply, winner, reservationId);
  // ...or the hold ended, or it already has an order made with another key.
  const reason = hold.status === "HELD" ? "already has an order" : `is ${hold.status}`;
  return reply.code(409).send({ error: `Reservation ${reason}` });
}

// Like the gate for reserves, but separate, so a rush there cannot keep out buyers who pay.
const gate = new Gate(5);
const limiter = new UserLimiter();

export function checkoutRoutes(app: FastifyInstance, clients: Clients): void {
  app.post<CheckoutRoute>(
    "/api/checkout",
    { schema: checkoutSchema, onRequest: refuseLate },
    async (request, reply) => {
      const userId = await readUserId(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "Missing or invalid token" });

      const wait = limiter.check(userId);
      if (wait > 0) return tryLater(reply, "Too many requests", wait);

      // The answer goes in an object, because it is undefined when checkout() has already sent an
      // error itself. Without the object, that would look like "no turn at the gate".
      const turn = await gate.run(async () => ({
        answer: await checkout(request, reply, clients, userId),
      }));
      return turn ? turn.answer : tooBusy(reply);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/orders/:id",
    { schema: orderSchema },
    async (request, reply) => {
      const userId = await readUserId(request.headers.authorization);
      if (!userId) return reply.code(401).send({ error: "Missing or invalid token" });

      const order = await findOrder(userId, request.params.id);
      return order ?? reply.code(404).send({ error: "Order not found" });
    },
  );
}
