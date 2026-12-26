const MAX_STORES = 1000; // We have 500 stores. The limit stops made-up store IDs from filling memory.
const MAX_AGE_MS = 5000;

type Entry = { list: Promise<string>; loadedAt: number };

// Keeps each store's product list in memory, ready to send.
//
// The entry is added when loading starts, not when it ends. That gives us two things:
//   1. If 1,000 people ask at once, the first one loads the list and the rest wait for it.
//   2. No old list can sneak in. Say stock changes while a list is loading: remove() deletes the
//      entry, the old list goes only to those already waiting, and the next reader loads again.
//
// remove() is what keeps lists correct. The age limit is a safety net for when another copy of
// this service handled the event, which happens for a moment during a deploy.
export class StoreCache {
  readonly #entries = new Map<string, Entry>();
  readonly #load: (storeId: string) => Promise<string>;

  constructor(load: (storeId: string) => Promise<string>) {
    this.#load = load;
  }

  get(storeId: string): Promise<string> {
    const known = this.#entries.get(storeId);
    if (known && Date.now() - known.loadedAt < MAX_AGE_MS) return known.list;

    const entry = { list: this.#load(storeId), loadedAt: Date.now() };
    this.#entries.delete(storeId); // So that it moves to the end, as the newest.
    this.#entries.set(storeId, entry);
    if (this.#entries.size > MAX_STORES) this.#entries.delete(this.#entries.keys().next().value!);

    // Never remember a failure. The next reader tries again.
    entry.list.catch(() => {
      if (this.#entries.get(storeId) === entry) this.#entries.delete(storeId);
    });
    return entry.list;
  }

  remove(storeId: string): void {
    this.#entries.delete(storeId);
  }

  clear(): void {
    this.#entries.clear();
  }
}
