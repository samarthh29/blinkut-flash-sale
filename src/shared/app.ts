import Fastify from "fastify";

// The starting point for every service: Fastify with our logging.
export function createApp(options: { logger: boolean }) {
  // Fastify logs two lines per request. In a rush that costs more than answering some of them,
  // so we write one line when a request is done, and none for those we turned away.
  const app = Fastify({ logger: options.logger, disableRequestLogging: true });
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode === 429 || request.url === "/health") return;
    request.log.info(
      {
        method: request.method,
        url: request.url,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      "request",
    );
  });
  return app;
}
