import type { FastifyBaseLogger } from "fastify";

// Runs a background job again and again, by default about once a second. Runs never overlap.
// If the job returns true there is more to do, so the next run starts right away.
// The returned function stops the loop and waits for a run in progress.
export function repeat(
  name: string,
  log: FastifyBaseLogger,
  job: () => Promise<boolean>,
  pauseMs = 1000,
): () => Promise<void> {
  const stopping = new AbortController();

  const loop = async () => {
    while (!stopping.signal.aborted) {
      let more = false;
      try {
        more = await job();
      } catch (error) {
        // For example, the database is restarting. Try again after the pause.
        log.error(error, `${name} failed`);
      }
      if (!more) await pause(pauseMs, stopping.signal);
    }
  };

  const finished = loop();
  return () => {
    stopping.abort();
    return finished;
  };
}

// Waits, but ends early if the signal fires.
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
