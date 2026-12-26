import assert from "node:assert/strict";
import { test } from "node:test";
import { StoreCache } from "../src/catalog/cache.ts";

// A fake database. Each load waits until the test finishes it.
function setup() {
  const loads: { storeId: string; finish: (list: string) => void; fail: (e: Error) => void }[] = [];
  const cache = new StoreCache(
    (storeId) => new Promise((finish, fail) => loads.push({ storeId, finish, fail })),
  );
  return { cache, loads };
}

test("many readers at once cause one load, and later readers none", async () => {
  const { cache, loads } = setup();
  const readers = Array.from({ length: 1000 }, () => cache.get("s1"));
  assert.equal(loads.length, 1);
  loads[0]!.finish("list");
  assert.deepEqual(new Set(await Promise.all(readers)), new Set(["list"]));
  await cache.get("s1");
  assert.equal(loads.length, 1);
});

test("a change during a load never leaves the old list in the cache", async () => {
  const { cache, loads } = setup();
  const early = cache.get("s1"); // Reads the old stock from the database.
  cache.remove("s1"); // The stock changes.
  loads[0]!.finish("old");
  assert.equal(await early, "old");

  const next = cache.get("s1");
  assert.equal(loads.length, 2);
  loads[1]!.finish("new");
  assert.equal(await next, "new");
  assert.equal(await cache.get("s1"), "new");
});

test("changing one store keeps the others cached", async () => {
  const { cache, loads } = setup();
  cache.get("s1");
  cache.get("s2");
  cache.remove("s1");
  cache.get("s1");
  cache.get("s2");
  assert.deepEqual(loads.map((load) => load.storeId), ["s1", "s2", "s1"]);
});

test("a failed load is not remembered", async () => {
  const { cache, loads } = setup();
  const failed = cache.get("s1");
  loads[0]!.fail(new Error("database down"));
  await assert.rejects(failed, /database down/);
  cache.get("s1");
  assert.equal(loads.length, 2);
});

test("lists are loaded again after 5 seconds, and memory is limited", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { cache, loads } = setup();
  cache.get("s1");
  t.mock.timers.tick(4999);
  cache.get("s1");
  assert.equal(loads.length, 1);
  t.mock.timers.tick(1);
  cache.get("s1");
  assert.equal(loads.length, 2);

  for (let i = 0; i < 1000; i++) cache.get(`other-${i}`); // Pushes s1, the oldest, out.
  cache.get("s1");
  assert.equal(loads.at(-1)!.storeId, "s1");
});
