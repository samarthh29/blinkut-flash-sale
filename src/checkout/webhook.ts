import type { FastifyInstance } from "fastify";
import { isValidSignature } from "../shared/webhookSignature.ts";
import type { Clients } from "./clients.ts";
import { finishOrder, recordPayment } from "./saga.ts";
import { readPaymentEvent } from "./webhookFormat.ts";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function webhookRoute(app: FastifyInstance, clients: Clients): void {
  // register() makes a separate area, so the raw body setting below affects only this route.
  app.register(async (area) => {
    // Keep the body as raw bytes, because the signature was made from exactly those bytes.
    area.removeAllContentTypeParsers();
    area.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));

    area.post("/api/payments/webhook", async (request, reply) => {
      // 1. Is it really from someone who knows the secret, and recent? Check before reading it.
      const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      if (!isValidSignature(request.headers["x-signature"], rawBody)) {
        request.log.warn("Webhook rejected: invalid or old signature");
        return reply.code(401).send({ error: "Invalid or old signature" });
      }

      // 2. What does it say? Anything unclear is refused, never treated as paid.
      const event = readPaymentEvent(parseJson(rawBody));
      if ("problem" in event) {
        request.log.warn({ problem: event.problem }, "Webhook rejected: not understood");
        return reply.code(400).send({ error: event.problem });
      }

      // 3. Save the result. From here on it cannot be lost.
      const recorded = UUID.test(event.orderId) ? await recordPayment(event) : "unknown order";
      const { orderId: order_id, outcome } = event;
      request.log.info({ order_id, outcome, recorded }, "Webhook received");
      if (recorded === "unknown order") return reply.code(404).send({ error: "Order not found" });

      // 4. Finish the order now if we can. If inventory is down, the worker does it later,
      //    so the sender still gets a 200: we have the news and need no repeat.
      try {
        return { received: true, status: await finishOrder(clients, event.orderId, request.log) };
      } catch (error) {
        request.log.error(error, "Could not finish the order yet, the worker will retry");
        return { received: true, status: "PENDING_PAYMENT" };
      }
    });
  });
}

function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString("utf8"));
  } catch {
    return undefined; // readPaymentEvent reports this as "not a JSON object".
  }
}
