import type { FastifyBaseLogger } from "fastify";
import type { Event } from "./outbox.ts";
import type { Redis } from "./redis.ts";
import { repeat } from "./repeat.ts";

const BATCH_SIZE = 500;
const WAIT_MS = 1000;
const CONSUMER = "worker-1"; // One reader per group, so events are handled in order.

type Entry = { id: string; message: Record<string, string> | null };
interface Consumer {
  stream: string;
  group: string;
  handle: (events: Event[]) => Promise<unknown>;
  // Runs on the first start, and after Redis has lost its data.
  onNewGroup?: () => Promise<unknown>;
}

// Reads one batch from a stream, handles it, then tells Redis it is done (an "ack").
//
// Redis remembers which events each group has received but not acked. If handling fails or we
// crash, there is no ack, so the same events come back on the next run. That means events can
// be handled twice, so "handle" must be safe to repeat.
export async function consumeBatch(redis: Redis, consumer: Consumer): Promise<number> {
  const { stream, group, handle, onNewGroup } = consumer;
  const read = async (id: "0" | ">", block?: number): Promise<Entry[]> => {
    const reply = await redis.xReadGroup(group, CONSUMER, { key: stream, id }, {
      COUNT: BATCH_SIZE,
      ...(block && { BLOCK: block }),
    });
    return reply?.[0]?.messages ?? [];
  };

  let entries: Entry[];
  try {
    entries = await read("0"); // First, events we received earlier but never finished.
    if (entries.length === 0) entries = await read(">", WAIT_MS); // Then wait for new ones.
  } catch (error) {
    if (!String(error).includes("NOGROUP")) throw error;
    // First start, or Redis lost its memory. Create the group last: if onNewGroup fails,
    // we come back here on the next run. "0" means read the stream from its beginning.
    await onNewGroup?.();
    await redis.xGroupCreate(stream, group, "0", { MKSTREAM: true });
    return 0;
  }
  if (entries.length === 0) return 0;

  // An entry can be empty if the stream dropped it to save memory before we finished it.
  const events = entries.flatMap(({ message }) =>
    message?.event ? [JSON.parse(message.event) as Event] : [],
  );
  if (events.length > 0) await handle(events);
  await redis.xAck(stream, group, entries.map((entry) => entry.id));
  return entries.length;
}

// Keeps reading until the returned function is called. Waiting for new events holds up the
// connection, so give each consumer its own.
export function startConsumer(redis: Redis, log: FastifyBaseLogger, consumer: Consumer) {
  return repeat(`Consumer ${consumer.group}`, log, async () => {
    const handled = await consumeBatch(redis, consumer);
    if (handled > 0) log.info({ group: consumer.group, handled }, "Events handled");
    return true; // Read again at once. The read itself waits when there is nothing new.
  });
}
