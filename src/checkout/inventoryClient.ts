import type { Reservation } from "../inventory/readReservation.ts";
import { requireEnv } from "../shared/env.ts";

const TIMEOUT_MS = 3000;
const serviceToken = requireEnv("SERVICE_TOKEN");

// Asks the inventory service about a hold. Returns null if it does not exist.
// Throws if inventory is down or slow, so checkout never waits forever.
export async function getReservation(inventoryUrl: string, id: string): Promise<Reservation | null> {
  const response = await fetch(`${inventoryUrl}/internal/reservations/${id}`, {
    headers: { "x-service-token": serviceToken },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Inventory answered ${response.status}`);
  return (await response.json()) as Reservation;
}
