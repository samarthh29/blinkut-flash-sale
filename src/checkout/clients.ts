// How checkout talks to the inventory service and the payment provider.
import type { Reservation } from "../inventory/readReservation.ts";
import { requireEnv } from "../shared/env.ts";

const TIMEOUT_MS = 3000;
const serviceToken = requireEnv("SERVICE_TOKEN");

// Every call has a time limit, so a slow service can never make checkout wait forever.
// Throws if the service is down, or gives an answer that is not in "expected".
async function call(method: string, url: string, expected: number[], body?: object) {
  const response = await fetch(url, {
    method,
    headers: {
      "x-service-token": serviceToken,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${url} answered ${response.status}`);
  }
  return response;
}

export type Clients = ReturnType<typeof createClients>;

export function createClients(inventoryUrl: string, paymentUrl: string) {
  const holdUrl = (id: string) => `${inventoryUrl}/internal/reservations/${id}`;

  return {
    // Returns null if the hold does not exist.
    async getHold(id: string): Promise<Reservation | null> {
      const response = await call("GET", holdUrl(id), [200, 404]);
      return response.status === 404 ? null : ((await response.json()) as Reservation);
    },

    // True: the units are sold. False: the hold had already ended, so there is nothing to sell.
    async confirmHold(id: string): Promise<boolean> {
      return (await call("POST", `${holdUrl(id)}/confirm`, [200, 404, 409])).status === 200;
    },

    // True: the units are not held any more. False: they were already sold.
    async releaseHold(id: string): Promise<boolean> {
      return (await call("POST", `${holdUrl(id)}/release`, [200, 404, 409])).status !== 409;
    },

    async requestPayment(order_id: string, amount_paise: number, mock: string | null) {
      await call("POST", `${paymentUrl}/payments`, [202], { order_id, amount_paise, mock });
    },

    async refund(order_id: string) {
      await call("POST", `${paymentUrl}/refunds`, [200], { order_id });
    },
  };
}
