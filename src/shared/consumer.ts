import type { FastifyBaseLogger } from "fastify";
import { pool } from "./db.ts";
import { describe } from "./logBuffer.ts";
import type { Event } from "./outbox.ts";
import type { Redis } from "./redis.ts";
import { repeat } from "./repeat.ts";

const BATCH_SIZE = 500;
const WAIT_MS = 1000;
const MAX_TRIES = 5;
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
export async function consumeBatch(
  redis: Redis,
  consumer: Consumer,
  log?: Pick<FastifyBaseLogger, "error">,
): Promise<number> {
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

  try {
    await handleEntries(entries, handle);
  } catch (error) {
    // Usually something is down for a moment. No ack, so we get the same events again.
    const tries = await redis.xPendingRange(stream, group, entries[0]!.id, entries[0]!.id, 1);
    if ((tries[0]?.deliveriesCounter ?? 0) < MAX_TRIES) throw error;
    await setBrokenAside(entries, consumer, log);
  }
  await redis.xAck(stream, group, entries.map((entry) => entry.id));
  return entries.length;
}

async function handleEntries(entries: Entry[], handle: Consumer["handle"]): Promise<void> {
  // An entry can be empty if the stream dropped it to save memory before we finished it.
  const events = entries.flatMap(({ message }) =>
    message?.event ? [JSON.parse(message.event) as Event] : [],
  );
  if (events.length > 0) await handle(events);
}

// A batch keeps failing, so there is probably an event in it that can never be handled. Handles
// them one by one and moves only the broken ones to a table (see ops/deadLetters.ts).
//
// If the database is down, everything fails. But then saving to that table fails too, so we stop
// here without an ack and try again later. An outage does not turn good events into dead letters.
async function setBrokenAside(
  entries: Entry[],
  { stream, group, handle }: Consumer,
  log?: Pick<FastifyBaseLogger, "error">,
): Promise<void> {
  for (const entry of entries) {
    try {
      await handleEntries([entry], handle);
    } catch (error) {
      await pool.query(
        `INSERT INTO ops.dead_letters (stream, consumer_group, entry_id, event, error)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [stream, group, entry.id, entry.message!.event, describe(error as Error)],
      );
      log?.error(error, `Event set aside by ${group}`);
    }
  }
}

// Keeps reading until the returned function is called. Waiting for new events holds up the
// connection, so give each consumer its own.
export function startConsumer(redis: Redis, log: FastifyBaseLogger, consumer: Consumer) {
  return repeat(`Consumer ${consumer.group}`, log, async () => {
    const handled = await consumeBatch(redis, consumer, log);
    if (handled > 0) log.info({ group: consumer.group, handled }, "Events handled");
    return true; // Read again at once. The read itself waits when there is nothing new.
  });
}
