const jobs: (() => Promise<unknown>)[] = [];

// Registers work to finish before the program exits, such as requests in progress.
// Several services can share one process, so everyone finishes before anyone exits.
export function onShutdown(job: () => Promise<unknown>): void {
  jobs.push(job);
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await Promise.allSettled(jobs.map((job) => job()));
    process.exit(0);
  });
}
