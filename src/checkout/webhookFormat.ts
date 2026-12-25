export type Outcome = "SUCCEEDED" | "FAILED";
export type PaymentEvent = { orderId: string; eventId: string | null; outcome: Outcome };

// Only these exact words count. Anything else, such as "pending" or "authorized", is unknown.
const OUTCOMES = new Map<string, Outcome>([
  ["succeeded", "SUCCEEDED"],
  ["success", "SUCCEEDED"],
  ["successful", "SUCCEEDED"],
  ["paid", "SUCCEEDED"],
  ["captured", "SUCCEEDED"],
  ["completed", "SUCCEEDED"],
  ["failed", "FAILED"],
  ["failure", "FAILED"],
  ["declined", "FAILED"],
  ["canceled", "FAILED"],
  ["cancelled", "FAILED"],
]);

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Returns the first of these fields that holds text or a number.
function pick(fields: Fields, ...names: string[]): string | null {
  for (const name of names) {
    const value = fields[name];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
  }
  return null;
}

// "payment.succeeded", "PAYMENT_SUCCEEDED" and "succeeded" all mean the same.
const toOutcome = (text: string) =>
  OUTCOMES.get(text.toLowerCase().replace(/^payment(_intent)?[._-]/, ""));

// Different senders name their fields differently, so this accepts the common names,
// at the top level or inside "data". Returns a problem instead of guessing.
export function readPaymentEvent(body: unknown): PaymentEvent | { problem: string } {
  if (!isObject(body)) return { problem: "Body must be a JSON object" };
  const data = isObject(body.data) ? body.data : {};

  const orderId = pick(body, "order_id", "orderId") ?? pick(data, "order_id", "orderId");
  if (!orderId) return { problem: "Missing order id" };

  const eventId = pick(body, "event_id", "eventId", "id") ?? pick(data, "event_id", "eventId", "id");

  // "status" decides. "type" is used when there is no status, and must not contradict it.
  const status = pick(body, "status") ?? pick(data, "status");
  const type = pick(body, "type") ?? pick(data, "type");
  const outcome = toOutcome(status ?? type ?? "");
  if (!outcome) return { problem: `Unknown payment status: ${status ?? type ?? "missing"}` };
  const typeOutcome = type && toOutcome(type);
  if (typeOutcome && typeOutcome !== outcome) {
    return { problem: `Status "${status}" contradicts type "${type}"` };
  }

  return { orderId, eventId, outcome };
}
