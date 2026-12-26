import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApp } from "../src/catalog/app.ts";
import { WaitingRoom } from "../src/catalog/waitingRoom.ts";
import { pool } from "../src/shared/db.ts";
import { connectRedis } from "../src/shared/redis.ts";

// A real rebuild deletes every product, which would break tests running at the same time.
// npm run rebuild checks that part on a running server.
test("rebuild needs the admin token, and does not exist without one", async (t) => {
  let replays = 0;
  const replay = async () => ++replays;
  const redis = connectRedis(console);
  const room = new WaitingRoom(redis);
  const app = buildApp({ replay, room, adminToken: "right", logger: false });
  const appWithoutToken = buildApp({ replay, room, logger: false });
  t.after(() => Promise.all([app.close(), appWithoutToken.close(), redis.close(), pool.end()]));

  const rebuild = (target: typeof app, headers = {}) =>
    target.inject({ method: "POST", url: "/api/admin/catalog/rebuild", headers });
  assert.equal((await rebuild(app)).statusCode, 401);
  assert.equal((await rebuild(app, { "x-admin-token": "wrong" })).statusCode, 401);
  assert.equal((await rebuild(appWithoutToken, { "x-admin-token": "" })).statusCode, 404);
  assert.equal(replays, 0);
});
