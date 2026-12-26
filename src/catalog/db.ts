import { createPool } from "../shared/db.ts";

// The catalog has its own few connections. On our free server all services run in one process,
// and in a rush, reserves queue up for the shared connections. The catalog must not wait there.
export const catalogPool = createPool(5);
