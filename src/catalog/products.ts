import type { FastifyInstance } from "fastify";
import { pool } from "../shared/db.ts";

// Reads only the catalog's own table, never inventory. Anyone can browse, so no token is needed.
export function productsRoute(app: FastifyInstance): void {
  app.get<{ Params: { storeId: string } }>("/api/stores/:storeId/products", async (request) => {
    const { storeId } = request.params;
    const result = await pool.query(
      `SELECT product_id, name, price_paise, available, updated_at
       FROM catalog.products WHERE store_id = $1 ORDER BY name, product_id`,
      [storeId],
    );
    return { store_id: storeId, products: result.rows };
  });
}
