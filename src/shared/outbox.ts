import type { FastifyBaseLogger } from "fastify";
import { inTransaction, pool } from "./db.ts";
import type { Redis } from "./redis.ts";
import { repeat } from "./repeat.ts";

const BATCH_SIZE = 500;
// Old entries are dropped from the stream to save memory. The outbox table keeps them all.
const STREAM_LENGTH = 10_000;

export interface Event {
  event_id: string;
  type: string;
  occurred_at: string;
  data: Record<string, unknown>;
}

// The services that have an outbox table, each in its own schema.
export type OutboxSchema = "inventory" | "checkout";

type Send = (events: Event[]) => Promise<unknown>;

// Sends one batch of waiting events and returns how many it sent. Oldest first, but new events
// go before replayed ones, so a long replay never holds up news about current sales.
//
// Send first, mark as sent second. If we crash in between, the batch is sent again after
// the restart. So an event can arrive twice but is never lost ("at least once").
export async function publishBatch(schema: OutboxSchema, send: Send): Promise<number> {
  return inTransaction(async (db) => {
    // Only one publisher at a time, otherwise two could mix up the order.
    // The lock ends with the transaction, even if this process dies.
    const lock = await db.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS mine", [
      `${schema}.outbox`,
    ]);
    if (!lock.rows[0].mine) return 0;

    const waiting = await db.query(
      `SELECT id, type, data, created_at FROM ${schema}.outbox
       WHERE published_at IS NULL ORDER BY replayed, id LIMIT $1`,
      [BATCH_SIZE],
    );
    if (waiting.rows.length === 0) return 0;

    await send(
      waiting.rows.map((row) => ({
        event_id: `${schema}-${row.id}`,
        type: row.type,
        occurred_at: row.created_at.toISOString(),
        data: row.data,
      })),
    );
    await db.query(`UPDATE ${schema}.outbox SET published_at = now() WHERE id = ANY($1)`, [
      waiting.rows.map((row) => row.id),
    ]);
    return waiting.rows.length;
  });
}

// Events not sent yet. If this keeps growing, Redis is down or the publisher is stuck.
export async function countWaiting(schema: OutboxSchema): Promise<number> {
  const result = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${schema}.outbox WHERE published_at IS NULL`,
  );
  return result.rows[0]?.count ?? 0;
}

// Adds events to the end of a Redis stream. One connection keeps them in order.
export function sendToStream(redis: Redis, stream: string): Send {
  return (events) =>
    Promise.all(
      events.map((event) =>
        redis.xAdd(stream, "*", { event: JSON.stringify(event) }, {
          TRIM: { strategy: "MAXLEN", strategyModifier: "~", threshold: STREAM_LENGTH },
        }),
      ),
    );
}

// Keeps publishing until the returned function is called.
export function startPublisher(schema: OutboxSchema, send: Send, log: FastifyBaseLogger) {
  return repeat("Event publisher", log, async () => {
    const sent = await publishBatch(schema, send);
    if (sent > 0) log.info({ sent }, "Events published");
    return sent === BATCH_SIZE;
  });
}
