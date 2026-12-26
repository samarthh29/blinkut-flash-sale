// A pretend payment provider, like a tiny Razorpay. It takes a payment request, waits,
// then reports the result with a signed webhook. No real money is involved.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../shared/app.ts";
import { CORRELATION_HEADER, correlationId } from "../shared/correlation.ts";
import { isFromOurServices } from "../shared/serviceAuth.ts";
import { signWebhook } from "../shared/webhookSignature.ts";

export interface PaymentOptions {
  webhookUrl: string;
  delayMs: number;
  failureRate: number; // 0 = never fails, 1 = always fails
  logger: boolean;
}

const RETRY_PAUSES_MS = [500, 1000, 2000, 4000, 8000];

const orderId = { type: "string", format: "uuid" };
const paymentSchema = {
  type: "object",
  required: ["order_id", "amount_paise"],
  properties: {
    order_id: orderId,
    amount_paise: { type: "integer", minimum: 0 },
    mock: { type: ["string", "null"], enum: ["fail", "none", null] },
  },
};
const refundSchema = { type: "object", required: ["order_id"], properties: { order_id: orderId } };

type PaymentBody = { order_id: string; amount_paise: number; mock?: "fail" | "none" | null };

export function buildApp(options: PaymentOptions) {
  const app = createApp("payment", options);

  // Orders already charged or refunded. Asking again for the same order does nothing new.
  // Kept in memory, which is fine for a mock: a restart forgets them.
  const charged = new Set<string>();
  const refunded = new Set<string>();

  app.get("/health", { logLevel: "warn" }, async () => ({ status: "ok" }));

  app.addHook("onRequest", async (request, reply) => {
    if (request.url !== "/health" && !isFromOurServices(request.headers["x-service-token"])) {
      return reply.code(401).send({ error: "Missing or invalid service token" });
    }
  });

  app.post<{ Body: PaymentBody }>(
    "/payments",
    { schema: { body: paymentSchema } },
    async (request, reply) => {
      const { order_id, amount_paise, mock } = request.body;
      if (!charged.has(order_id)) {
        charged.add(order_id);
        // Not awaited: the result comes later, by webhook, like a real provider.
        if (mock !== "none") void reportResult(order_id, amount_paise, mock === "fail");
      }
      return reply.code(202).send({ accepted: true });
    },
  );

  app.post<{ Body: { order_id: string } }>(
    "/refunds",
    { schema: { body: refundSchema } },
    async (request) => {
      const { order_id } = request.body;
      if (!refunded.has(order_id)) {
        refunded.add(order_id);
        app.log.info({ order_id }, "Refunded");
      }
      return { refunded: true };
    },
  );

  async function reportResult(order_id: string, amount_paise: number, forceFailure: boolean) {
    await sleep(options.delayMs);
    const failed = forceFailure || Math.random() < options.failureRate;
    const body = JSON.stringify({
      event_id: `evt_${randomUUID()}`,
      order_id,
      status: failed ? "failed" : "succeeded",
      amount_paise,
    });

    // Try again if checkout is down. The event_id stays the same, so repeats are harmless.
    for (const pauseMs of [...RETRY_PAUSES_MS, 0]) {
      try {
        const response = await fetch(options.webhookUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-signature": signWebhook(body),
            [CORRELATION_HEADER]: correlationId()!, // Still the request that asked for payment.
          },
          body,
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok) return;
        app.log.warn({ order_id, status: response.status }, "Webhook was not accepted");
        if (response.status < 500) return; // Sending the same thing again will not help.
      } catch (error) {
        app.log.warn({ order_id, error }, "Webhook could not be delivered");
      }
      await sleep(pauseMs);
    }
    app.log.error({ order_id }, "Gave up delivering webhook");
  }

  return app;
}
