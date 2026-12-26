import pg from "pg";
import { requireEnv } from "./env.ts";

// A hosted database gives one DATABASE_URL. Our own Postgres uses separate settings.
const connection = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : {
      host: process.env.POSTGRES_HOST ?? "127.0.0.1",
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      user: requireEnv("POSTGRES_USER"),
      password: requireEnv("POSTGRES_PASSWORD"),
      database: requireEnv("POSTGRES_DB"),
    };

// A pool keeps connections open and shares them between requests
// (the same idea as HikariCP in Java).
export function createPool(max: number): pg.Pool {
  const pool = new pg.Pool({ ...connection, max, allowExitOnIdle: true });
  // The database can close a connection nobody is using, for example when it restarts.
  // The pool opens a new one when needed, but without this listener Node would crash.
  pool.on("error", (error) => console.error("Idle database connection closed:", error.message));
  return pool;
}

export const pool = createPool(20);

// Runs all the work in one transaction: everything is saved, or nothing is.
export async function inTransaction<T>(work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
