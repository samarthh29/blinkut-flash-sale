import { randomUUID } from "node:crypto";
import { pool } from "../src/shared/db.ts";

// Random IDs, so tests never touch real data or each other.
export function newTestIds() {
  return {
    store_id: `test-store-${randomUUID()}`,
    product_id: `test-product-${randomUUID()}`,
  };
}

export async function readStock(store_id: string, product_id: string) {
  const result = await pool.query(
    `SELECT total, available, reserved, sold FROM inventory.stock
     WHERE store_id = $1 AND product_id = $2`,
    [store_id, product_id],
  );
  return result.rows[0];
}

export async function deleteTestData(store_id: string, product_id: string): Promise<void> {
  await pool.query("DELETE FROM catalog.products WHERE store_id = $1", [store_id]);
  await pool.query("DELETE FROM checkout.outbox WHERE data->>'store_id' = $1", [store_id]);
  await pool.query("DELETE FROM inventory.outbox WHERE data->>'store_id' = $1", [store_id]);
  await pool.query("DELETE FROM inventory.reservations WHERE store_id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.stock WHERE store_id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.stores WHERE id = $1", [store_id]);
  await pool.query("DELETE FROM inventory.products WHERE id = $1", [product_id]);
}
