// Runs each file in db/migrations once, in name order (like Flyway in Java).
import { readdir, readFile } from "node:fs/promises";
import { inTransaction, pool } from "../shared/db.ts";

const folder = new URL("../../db/migrations/", import.meta.url);

await inTransaction(async (db) => {
  // If two copies start together, the second waits here for the first.
  await db.query("SELECT pg_advisory_xact_lock(1)");
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");

  const done = await db.query<{ name: string }>("SELECT name FROM schema_migrations");
  const doneNames = new Set(done.rows.map((row) => row.name));

  for (const name of (await readdir(folder)).sort()) {
    if (doneNames.has(name)) continue;
    await db.query(await readFile(new URL(name, folder), "utf8"));
    await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    console.log(`Applied ${name}`);
  }
});

console.log("Database is up to date");
await pool.end();
