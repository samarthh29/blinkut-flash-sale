import type { FastifyInstance } from "fastify";
import { StoreCache } from "./cache.ts";
import { catalogPool } from "./db.ts";

export const productLists = new StoreCache(loadProducts);

// Reads only the catalog's own table, never inventory. Returns finished JSON,
// so a cached list needs no work at all to send.
async function loadProducts(storeId: string): Promise<string> {
  const result = await catalogPool.query(
    `SELECT product_id, name, price_paise, available, flash, updated_at
     FROM catalog.products WHERE store_id = $1 ORDER BY name, product_id`,
    [storeId],
  );
  return JSON.stringify({ store_id: storeId, products: result.rows });
}

// Anyone can browse, so no token is needed.
export function productsRoute(app: FastifyInstance): void {
  app.get<{ Params: { storeId: string } }>("/api/stores/:storeId/products", async (request, reply) =>
    reply
      .type("application/json; charset=utf-8")
      .send(await productLists.get(request.params.storeId)),
  );
}
