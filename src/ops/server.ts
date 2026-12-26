import { onShutdown } from "../shared/shutdown.ts";
import { buildApp } from "./app.ts";

const app = buildApp({ logger: true });

await app.listen({
  host: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3005),
});

onShutdown(() => app.close());
