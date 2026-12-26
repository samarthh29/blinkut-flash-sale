// Runs a k6 script in Docker, so k6 needs no installation.
// Usage: npm run load -- -e BASE_URL=<server address> [more k6 options]
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const [script, ...options] = process.argv.slice(2);
mkdirSync("load/results", { recursive: true });
const docker = spawn(
  "docker",
  [
    "run", "--rm", "-i",
    // Lets k6 in the container reach a server on this machine as host.docker.internal.
    "--add-host", "host.docker.internal:host-gateway",
    // On Linux, write the results as the current user. Windows does not need this.
    ...(process.getuid ? ["--user", `${process.getuid()}:${process.getgid?.()}`] : []),
    "-v", `${resolve("load")}:/load:ro`,
    "-v", `${resolve("load/results")}:/results`,
    "grafana/k6", "run", "--quiet", ...options, `/load/${script}`,
  ],
  { stdio: "inherit" },
);
docker.on("exit", (code) => process.exit(code ?? 1));
