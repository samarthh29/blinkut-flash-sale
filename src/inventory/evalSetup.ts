import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createToken } from "../shared/auth.ts";
import { inTransaction } from "../shared/db.ts";

interface SetupBody {
  store_id: string;
  product_id: string;
  stock: number;
  users: number;
  // Our additions, all optional.
  flash?: boolean; // Sell this product through the waiting room.
  lat?: number; // Where the store is.
  lng?: number;
}

// Fastify checks the body against this before our code runs, and replies 400 if it is wrong.
const bodySchema = {
  type: "object",
  required: ["store_id", "product_id", "stock", "users"],
  properties: {
    store_id: { type: "string", minLength: 1 },
    product_id: { type: "string", minLength: 1 },
    stock: { type: "integer", minimum: 0, maximum: 1_000_000 },
    users: { type: "integer", minimum: 1, maximum: 10_000 },
    flash: { type: "boolean" },
    lat: { type: "number", minimum: -90, maximum: 90 },
    lng: { type: "number", minimum: -180, maximum: 180 },
  },
  dependencies: { lat: ["lng"], lng: ["lat"] }, // Both or neither.
};

// For new stores without a location, and for all new products.
const DEFAULT_LAT = 12.9716; // central Bengaluru
const DEFAULT_LNG = 77.5946;
const DEFAULT_PRICE_PAISE = 10_000;

export function evalSetupRoute(app: FastifyInstance): void {
  app.post<{ Body: SetupBody }>(
    "/api/eval/setup",
    { schema: { body: bodySchema } },
    async (request) => {
      const { store_id, product_id, stock, users, flash = false, lat, lng } = request.body;

      await inTransaction(async (db) => {
        await db.query(
          `INSERT INTO inventory.stores (id, name, lat, lng) VALUES ($1, $1, $2, $3)
           ON CONFLICT (id) DO NOTHING`,
          [store_id, lat ?? DEFAULT_LAT, lng ?? DEFAULT_LNG],
        );
        if (lat !== undefined) {
          await db.query("UPDATE inventory.stores SET lat = $2, lng = $3 WHERE id = $1", [store_id, lat, lng]);
        }
        await db.query(
          `INSERT INTO inventory.products (id, name, price_paise) VALUES ($1, $1, $2)
           ON CONFLICT (id) DO NOTHING`,
          [product_id, DEFAULT_PRICE_PAISE],
        );
        // Calling setup again starts the test over. This locks the stock row first,
        // so reserves for this product wait until the reset is finished.
        await db.query(
          `INSERT INTO inventory.stock (store_id, product_id, total, available, flash)
           VALUES ($1, $2, $3, $3, $4)
           ON CONFLICT (store_id, product_id) DO UPDATE
           SET total = $3, available = $3, reserved = 0, sold = 0, flash = $4`,
          [store_id, product_id, stock, flash],
        );
        await db.query(
          "DELETE FROM inventory.reservations WHERE store_id = $1 AND product_id = $2",
          [store_id, product_id],
        );
      });

      const ids = Array.from({ length: users }, () => `user-${randomUUID()}`);
      return {
        users: await Promise.all(ids.map(async (id) => ({ id, token: await createToken(id) }))),
      };
    },
  );
}
