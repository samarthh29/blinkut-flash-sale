// Shared by the k6 scripts in this folder. k6 runs JavaScript in its own engine, not in Node.
import http from "k6/http";

// k6 runs in a container, where "localhost" would be the container itself.
export const BASE_URL = (__ENV.BASE_URL || "http://host.docker.internal").replace(/\/$/, "");

// "Sold out" (409) and "too busy, try again" (429) are correct answers in a flash sale.
// Everything else that is not a 200 counts as an error.
http.setResponseCallback(http.expectedStatuses(200, 409, 429));

export function post(path, body, token, headers = {}) {
  return http.post(BASE_URL + path, JSON.stringify(body), {
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers,
    },
    tags: { name: path },
  });
}

export function get(path, name, token) {
  return http.get(BASE_URL + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    tags: { name },
  });
}

// Creates a new store and product, so a test never touches other data.
export function createProduct(label, stock, users) {
  const run = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const item = { store_id: `load-${label}-store-${run}`, product_id: `load-${label}-${run}` };
  const response = post("/api/eval/setup", { ...item, stock, users });
  if (response.status !== 200) throw new Error(`eval/setup answered ${response.status}`);
  return { item, stock, tokens: response.json("users").map((user) => user.token) };
}
