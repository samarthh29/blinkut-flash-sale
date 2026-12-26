-- The log lines worth keeping: warnings, errors, failed requests, restarts and what happened to
-- each order. All lines also go to the normal log output, but we cannot search that from code.
CREATE TABLE ops.logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  logged_at      timestamptz NOT NULL,
  service        text NOT NULL,
  level          text NOT NULL,
  message        text NOT NULL,
  error          text,           -- What went wrong, without addresses or names.
  correlation_id text,
  data           jsonb NOT NULL  -- A few known fields, such as order_id. See logBuffer.ts.
);

CREATE INDEX logs_time ON ops.logs (logged_at);
CREATE INDEX logs_correlation ON ops.logs (correlation_id);
CREATE INDEX logs_order ON ops.logs ((data->>'order_id'));
