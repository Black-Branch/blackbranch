-- v182: notifications on people's devices (Web Push, ROADMAP 29a slice 1; web/app/lib/push/).
--
--   site.push_subscriptions  one row per device a signed-in person turned notifications on for: the
--                            browser's push endpoint (unique — one browser profile is one device),
--                            its two keys, the site key it was made under, the kinds it takes, a
--                            label from the browser's user agent. Bound to the SIGN-IN it was made in
--                            (site.user_sessions): signing out, a revoked session and deleting the
--                            account end it with that session; signing in again on the same device
--                            moves the session id and the row follows it.
--   site.push_events         what is sent: one row per go-live event (stream_id) and per admin
--                            announcement (announcement_id), never two — the unique keys are what make
--                            a re-read, a restart or a second web process unable to add another. The
--                            payload is stored when the event is taken, so every retry sends the same.
--   site.push_deliveries     one row per (event, device), made in the same statement as the event:
--                            the send queue. Pending rows are claimed by moving next_at past a lease
--                            (SKIP LOCKED), so two processes never send one row at once.
--
-- Idempotent: CREATE … IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS site.push_subscriptions (
  id               bigserial PRIMARY KEY,
  matrix_id        text NOT NULL REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  session_id       uuid NOT NULL REFERENCES site.user_sessions(session_id) ON DELETE CASCADE ON UPDATE CASCADE,
  endpoint         text NOT NULL UNIQUE CHECK (char_length(endpoint) BETWEEN 12 AND 1000),
  p256dh           text NOT NULL CHECK (char_length(p256dh) BETWEEN 80 AND 100),
  auth             text NOT NULL CHECK (char_length(auth) BETWEEN 16 AND 32),
  server_key       text NOT NULL CHECK (char_length(server_key) BETWEEN 80 AND 100),
  kinds            text[] NOT NULL DEFAULT '{golive,announcement}' CHECK (kinds <@ ARRAY['golive', 'announcement']::text[]),
  label            text CHECK (label IS NULL OR char_length(label) <= 80),
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_success_at  timestamptz,
  last_failure_at  timestamptz,
  last_error       text
);
CREATE INDEX IF NOT EXISTS push_subscriptions_matrix_idx ON site.push_subscriptions (matrix_id);
CREATE INDEX IF NOT EXISTS push_subscriptions_session_idx ON site.push_subscriptions (session_id);

CREATE TABLE IF NOT EXISTS site.push_events (
  id               bigserial PRIMARY KEY,
  kind             text NOT NULL CHECK (kind IN ('golive', 'announcement')),
  stream_id        text UNIQUE REFERENCES stream.go_live_events(stream_id) ON DELETE CASCADE,
  announcement_id  bigint UNIQUE REFERENCES site.announcements(id) ON DELETE CASCADE,
  payload          jsonb NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  CHECK ((kind = 'golive') = (stream_id IS NOT NULL)),
  CHECK ((kind = 'announcement') = (announcement_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS push_events_created_idx ON site.push_events (created_at);

CREATE TABLE IF NOT EXISTS site.push_deliveries (
  event_id         bigint NOT NULL REFERENCES site.push_events(id) ON DELETE CASCADE,
  subscription_id  bigint NOT NULL REFERENCES site.push_subscriptions(id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'expired')),
  tries            smallint NOT NULL DEFAULT 0,
  next_at          timestamptz,
  last_error       text,
  done_at          timestamptz,
  PRIMARY KEY (event_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS push_deliveries_due_idx ON site.push_deliveries (next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS push_deliveries_subscription_idx ON site.push_deliveries (subscription_id);

COMMENT ON TABLE site.push_subscriptions IS
  'Devices a signed-in person turned notifications on for (v182, web push/). Ends with the sign-in it was made in (session_id cascade).';
COMMENT ON TABLE site.push_events IS
  'What is sent as a notification (v182): one per go-live event, one per admin announcement; the payload is fixed when it is taken.';
COMMENT ON TABLE site.push_deliveries IS
  'The notification send queue (v182): one row per event and device; pending rows are claimed under a lease.';

INSERT INTO public.schema_migrations (version, note)
VALUES (182, 'web push: site.push_subscriptions, site.push_events, site.push_deliveries')
ON CONFLICT DO NOTHING;

COMMIT;
