// Picks the log lines worth keeping and holds them until savedLogs.ts writes them to the
// database, about every 10 seconds. The AI ops tools (src/ops) read them from there.
import { correlationId } from "./correlation.ts";

export interface KeptLine {
  logged_at: string;
  service: string;
  level: string;
  message: string;
  error?: string;
  correlation_id?: string;
  data: Record<string, unknown>;
}

// In a long outage the first lines tell us the most, so when it is full we drop the new ones.
const MAX_LINES = 500;
const WARN = 40; // The logger's number for "warn". Errors are 50.

// The tools are open to everyone, and an AI reads the result. So we keep only these fields, which
// we write ourselves, and never text that a visitor sent us, such as an address or a body.
const KEPT_FIELDS = [
  "route", "status", "ms", "order_id", "reservation_id", "outcome", "recorded",
  "payment_status", "type", "count", "version",
];

let lines: KeptLine[] = [];
let dropped = 0;

// Called by the logger for every line, with the arguments of log.info(...) and the like.
export function keepIfImportant(service: string, level: number, args: unknown[]): void {
  const [first, second] = args;
  const fields = (typeof first === "object" && first !== null ? first : {}) as Record<string, any>;
  const message = String(typeof first === "string" ? first : (second ?? ""));
  const important =
    level >= WARN || fields.status >= 500 || fields.order_id || message === "Service started";
  if (!important) return;
  if (lines.length >= MAX_LINES) {
    dropped++;
    return;
  }

  // Errors are logged as log.error(error, "...") or as a field: { order_id, error }.
  const error = [first, fields.error, fields.example].find((value) => value instanceof Error);
  lines.push({
    logged_at: new Date().toISOString(),
    service,
    level: level >= 50 ? "error" : level >= WARN ? "warn" : "info",
    message,
    error: error && describe(error),
    correlation_id: correlationId(),
    data: Object.fromEntries(
      KEPT_FIELDS.filter((name) => fields[name] != null).map((name) => [name, fields[name]]),
    ),
  });
}

// "GET /internal/... failed: The operation was aborted due to timeout"
export function describe(error: Error): string {
  const parts: string[] = [];
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    parts.push(current.message || (current as { code?: string }).code || current.name);
  }
  return parts
    .join(": ")
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "<id>") // So equal errors look equal.
    .replace(/\buser "[^"]*"/g, "user <hidden>")
    .replace(/\S*(:\/\/|@|\w\.\w|\w:\d)\S*/g, "<hidden>") // Addresses, hosts and emails.
    .slice(0, 300);
}

// Hands over the lines and starts empty.
export function takeLines(): KeptLine[] {
  const taken = lines;
  if (dropped > 0) {
    taken.push({
      logged_at: new Date().toISOString(), service: "logs", level: "warn",
      message: "Too many lines, some were not kept", data: { count: dropped },
    });
  }
  lines = [];
  dropped = 0;
  return taken;
}

// For lines that could not be saved. They go first, because they are older.
export function putBack(taken: KeptLine[]): void {
  const all = [...taken, ...lines];
  lines = all.slice(0, MAX_LINES);
  dropped += all.length - lines.length;
}
