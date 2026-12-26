import { correlationId } from "../shared/correlation.ts";
import { pool } from "../shared/db.ts";

export type OrderStatus = "PENDING_PAYMENT" | "CONFIRMED" | "FAILED" | "REFUNDED";

export interface Order {
  id: string;
  status: OrderStatus;
  reservation_id: string;
  store_id: string;
  product_id: string;
  qty: number;
  total_paise: number;
  created_at: string;
}

// Postgres sends bigint values as text, so total_paise is cast to a type that arrives as a number.
const COLUMNS = `id, status, reservation_id, store_id, product_id, qty,
  total_paise::float8 AS total_paise, created_at`;

// Every lookup includes the user, so nobody can read someone else's order.
export async function findOrder(userId: string, id: string): Promise<Order | undefined> {
  const result = await pool.query<Order>(
    `SELECT ${COLUMNS} FROM checkout.orders WHERE user_id = $1 AND id = $2`,
    [userId, id],
  );
  return result.rows[0];
}

export async function findOrderByKey(userId: string, key: string): Promise<Order | undefined> {
  const result = await pool.query<Order>(
    `SELECT ${COLUMNS} FROM checkout.orders WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, key],
  );
  return result.rows[0];
}

type NewOrder = Pick<Order, "reservation_id" | "store_id" | "product_id" | "qty" | "total_paise">;

// Adds the order, or returns undefined if this key or this hold already has one.
// The UNIQUE rules in the table decide, so two requests at the same moment cannot both add one.
export async function insertOrder(
  userId: string,
  key: string,
  order: NewOrder,
  mockPayment: string | null,
): Promise<Order | undefined> {
  const result = await pool.query<Order>(
    `INSERT INTO checkout.orders
       (user_id, idempotency_key, reservation_id, store_id, product_id, qty, total_paise,
        mock_payment, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING
     RETURNING ${COLUMNS}`,
    [
      userId,
      key,
      order.reservation_id,
      order.store_id,
      order.product_id,
      order.qty,
      order.total_paise,
      mockPayment,
      correlationId(),
    ],
  );
  return result.rows[0];
}
