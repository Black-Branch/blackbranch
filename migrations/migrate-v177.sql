-- v177: the webhook output (ADR 0147) — outbound, signed HTTP POSTs of the site's alerts.
--
--   webhook_endpoints   one row per address the admin added (Admin Panel → Utility → Webhooks): its
--                       name, https URL, on/off, the events it takes, and its signing secret —
--                       random, made by stream-api on add and on rotate, stored ENCRYPTED under
--                       INSTANCE_MASTER_KEY (secret_ct, the same v1 cipher as site.instance_secrets,
--                       bound to the row's id), so no reused id or restored row ever re-derives one.
--                       failing_since: the first failed attempt since the last delivered one (NULL =
--                       delivering, or nothing sent yet) — what the Doctor's row says.
--   webhook_deliveries  each delivery: the body as sent (bounded), its state, its tries. Pending rows
--                       are the queue, so a restart resumes them; finished rows are the log, kept to
--                       the newest 50 per endpoint by stream-api.
--
-- Idempotent: CREATE … IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS stream.webhook_endpoints (
  id              bigserial PRIMARY KEY,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  url             text NOT NULL CHECK (char_length(url) <= 500 AND url LIKE 'https://%'),
  enabled         boolean NOT NULL DEFAULT true,
  events          text[] NOT NULL DEFAULT '{}',
  secret_ct       text NOT NULL CHECK (secret_ct LIKE 'v1:%'),
  failing_since   timestamptz,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stream.webhook_deliveries (
  id           uuid PRIMARY KEY,
  endpoint_id  bigint NOT NULL REFERENCES stream.webhook_endpoints(id) ON DELETE CASCADE,
  event        text NOT NULL,
  body         text NOT NULL CHECK (octet_length(body) <= 16384),
  status       text NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'dropped')),
  tries        smallint NOT NULL DEFAULT 0,
  last_code    smallint,
  last_error   text,
  next_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz
);

CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint_idx ON stream.webhook_deliveries (endpoint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON stream.webhook_deliveries (next_at) WHERE status = 'pending';

COMMENT ON TABLE stream.webhook_endpoints IS
  'Webhook output endpoints (v177, ADR 0147). secret_ct: the random signing secret, encrypted under INSTANCE_MASTER_KEY (AAD webhook-endpoint:<id>).';
COMMENT ON TABLE stream.webhook_deliveries IS
  'Webhook deliveries (v177): pending rows are the queue (a restart resumes them), finished rows the log (newest 50 per endpoint kept).';

INSERT INTO public.schema_migrations (version, note)
VALUES (177, 'webhook output: stream.webhook_endpoints, stream.webhook_deliveries')
ON CONFLICT DO NOTHING;

COMMIT;
