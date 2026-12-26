import Fastify, { LogController } from "fastify";
import {
  CORRELATION_HEADER,
  chooseCorrelationId,
  correlationId,
  withCorrelationId,
} from "./correlation.ts";
import { keepIfImportant } from "./logBuffer.ts";

// The starting point for every service: Fastify with our logging. Logs are JSON, one object
// per line, and each line says which service wrote it and which request it belongs to.
export function createApp(service: string, options: { logger: boolean }) {
  const app = Fastify({
    logger: options.logger && {
      base: { service },
      formatters: { level: (label: string) => ({ level: label }) },
      // Added to every line, whoever writes it. Outside a request there is no ID.
      mixin: () => ({ correlation_id: correlationId() }),
      hooks: {
        // Runs for every line. "method" is the logger's own function that writes it.
        logMethod(args, method, level) {
          keepIfImportant(service, level, args);
          method.apply(this, args);
        },
      },
    },
    genReqId: (request) => chooseCorrelationId(request.headers[CORRELATION_HEADER]),
    // Fastify would make a new logger for each request, only to add the ID a second time.
    childLoggerFactory: (logger) => logger,
    // Fastify logs two lines per request. In a rush that costs more than answering some of
    // them, so we write one line when a request is done, and none for those we turned away.
    logController: new LogController({ disableRequestLogging: true }),
  });

  // Everything after done() runs with this request's ID.
  app.addHook("onRequest", (request, reply, done) => {
    reply.header(CORRELATION_HEADER, request.id); // So a buyer can quote it to support.
    withCorrelationId(request.id, done);
  });
  // Once more, because reading the body can continue outside of what we started above.
  app.addHook("preValidation", (request, _reply, done) => withCorrelationId(request.id, done));

  // Shows restarts and deploys, which explain many short outages.
  app.addHook("onListen", async () => {
    app.log.info({ version: process.env.RENDER_GIT_COMMIT ?? "local" }, "Service started");
  });

  // Something broke that we did not expect. The details are for our logs only. The buyer gets
  // the ID, which leads us to those details.
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status < 500) return reply.send(error); // A bad request: Fastify explains what is wrong.
    withCorrelationId(request.id, () => app.log.error(error, "Unexpected error"));
    return reply.code(status).send({ error: "Something went wrong", correlation_id: request.id });
  });

  // Another service stopped waiting for us. Its own log only says "timeout". This line shows
  // that we did get the request, so we were slow and not down.
  app.addHook("onRequestAbort", async (request) => {
    if (!request.url.startsWith("/internal")) return; // Buyers may leave whenever they like.
    withCorrelationId(request.id, () =>
      app.log.warn({ route: request.routeOptions.url }, "Caller stopped waiting for our answer"),
    );
  });

  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode === 429 || request.url === "/health") return;
    withCorrelationId(request.id, () =>
      app.log.info(
        {
          method: request.method,
          url: request.url,
          route: request.routeOptions.url,
          status: reply.statusCode,
          ms: Math.round(reply.elapsedTime),
        },
        "request",
      ),
    );
  });
  return app;
}
