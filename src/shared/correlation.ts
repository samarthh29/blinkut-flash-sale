import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

// A correlation ID marks everything that belongs to one request, in every service it touches.
// Search the logs for one ID and you see the whole story, in order.
//
// AsyncLocalStorage remembers the ID for all code that a request starts, also after an await.
// It is like ThreadLocal in Java, or the MDC in Log4j. So the logger and our HTTP calls can
// look it up, and no function has to pass it along.
const storage = new AsyncLocalStorage<string>();

export const CORRELATION_HEADER = "x-correlation-id";

export function correlationId(): string | undefined {
  return storage.getStore();
}

export function withCorrelationId<T>(id: string, work: () => T): T {
  return storage.run(id, work);
}

// Uses the ID the caller sent, or makes a new one. Anyone can send this header, so only short,
// plain IDs are accepted: nobody can put long or strange text in our logs.
export function chooseCorrelationId(sent: string | string[] | undefined): string {
  return typeof sent === "string" && /^[\w-]{8,64}$/.test(sent) ? sent : randomUUID();
}
