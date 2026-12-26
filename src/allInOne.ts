// Runs every service in one process, for free hosting that gives us one small container.
// Each service still has its own port and they still talk over HTTP, as they do in Docker Compose.
import { spawn } from "node:child_process";

// The host picks PORT for public traffic. That belongs to the gateway, not to our services.
const publicPort = process.env.PORT ?? "10000";
delete process.env.PORT;

await import("./payment/server.ts");
await import("./inventory/server.ts");
await import("./checkout/server.ts");
await import("./catalog/server.ts");
await import("./notification/server.ts");
await import("./ops/server.ts");

// Start the gateway last, so nothing is public until the services are ready.
const local = "127.0.0.1";
const gateway = spawn("caddy", ["run", "--config", "deploy/Caddyfile"], {
  // Only what it needs: the gateway never sees our secrets.
  env: {
    PATH: process.env.PATH,
    HOME: "/tmp",
    PORT: publicPort,
    INVENTORY_HOST: local,
    CHECKOUT_HOST: local,
    CATALOG_HOST: local,
    NOTIFICATION_HOST: local,
    OPS_HOST: local,
  },
  stdio: "inherit",
});

// Without the gateway nobody can reach us, so exit and let the host restart the container.
gateway.on("error", (error) => {
  console.error("Gateway could not start", error);
  process.exit(1);
});
gateway.on("exit", () => process.exit(1));
