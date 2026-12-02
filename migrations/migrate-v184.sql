-- v184: notifications on people's devices, slice 3 (ROADMAP 29a; web/app/lib/push/): quiet hours and
-- "send to my own push address" (an ntfy topic).
--
--   site.push_person            one row per person with a notification setting that is theirs, not a
--                               device's: quiet hours (an IANA time zone and a start and end minute of
--                               the day in it; all three NULL = off), the day's count of test sends to
--                               their own addresses (the per-account cap), and the rooms one of their
--                               browsers has on screen (so their own address is not pinged for a room
--                               they are reading).
--   site.push_addresses         a person's own push address (at most two): an ntfy topic URL, an
--                               optional access token (encrypted like the Matrix tokens, never sent
--                               back out), the kinds it takes. It is used only once the person typed
--                               back the code a test notification carried (code_hash; the code itself
--                               is never stored). Repeated refusals stop it (state 'stopped').
--   site.push_address_deliveries  the send queue for those addresses: the same shape and lease as
--                               site.push_deliveries, its own table so the browser-device path is
--                               unchanged.
--   site.push_deliveries        status 'held' + held_until: a direct message, a mention or a report
--                               that came during quiet hours waits for the one summary at their end.
--   site.push_events            kind 'summary': that one notification per person per quiet window
--                               (source_key 'quiet:…' — unique, so a restart or a second web process
--                               cannot make two).
--
-- Nothing existing changes meaning. Idempotent: IF NOT EXISTS; constraints dropped and re-added by name.
BEGIN;

CREATE TABLE IF NOT EXISTS site.push_person (
  matrix_id      text PRIMARY KEY REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  quiet_zone     text CHECK (quiet_zone IS NULL OR char_length(quiet_zone) BETWEEN 1 AND 64),
  quiet_start    smallint CHECK (quiet_start IS NULL OR quiet_start BETWEEN 0 AND 1439),
  quiet_end      smallint CHECK (quiet_end IS NULL OR quiet_end BETWEEN 0 AND 1439),
  tests_day      date,
  tests_n        smallint NOT NULL DEFAULT 0,
  viewing_rooms  text[] CHECK (viewing_rooms IS NULL OR cardinality(viewing_rooms) <= 8),
  viewing_until  timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_person_quiet_check CHECK (
    ((quiet_zone IS NULL) = (quiet_start IS NULL) AND (quiet_start IS NULL) = (quiet_end IS NULL))
    AND (quiet_start IS NULL OR quiet_start <> quiet_end))
);

CREATE TABLE IF NOT EXISTS site.push_addresses (
  id                   bigserial PRIMARY KEY,
  matrix_id            text NOT NULL REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  url                  text NOT NULL CHECK (char_length(url) BETWEEN 12 AND 300),
  token                text,
  state                text NOT NULL DEFAULT 'unconfirmed' CHECK (state IN ('unconfirmed', 'on', 'stopped')),
  code_hash            text CHECK (code_hash IS NULL OR char_length(code_hash) = 43),
  code_expires_at      timestamptz,
  code_tries           smallint NOT NULL DEFAULT 0,
  kinds                text[] NOT NULL DEFAULT '{}'
                       CHECK (kinds <@ ARRAY['golive', 'announcement', 'dm', 'mention', 'report']::text[]),
  matrix_pushkey       text,
  matrix_pushkey_hash  text,
  pusher_device        text,
  pusher_session       uuid REFERENCES site.user_sessions(session_id) ON DELETE SET NULL ON UPDATE CASCADE,
  fails                smallint NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  confirmed_at         timestamptz,
  last_test_at         timestamptz,
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  last_error           text,
  UNIQUE (matrix_id, url),
  CONSTRAINT push_addresses_pushkey_check CHECK ((matrix_pushkey IS NULL) = (matrix_pushkey_hash IS NULL)
    AND (matrix_pushkey_hash IS NULL OR char_length(matrix_pushkey_hash) = 43))
);
CREATE UNIQUE INDEX IF NOT EXISTS push_addresses_pushkey_idx ON site.push_addresses (matrix_pushkey_hash)
  WHERE matrix_pushkey_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS site.push_address_deliveries (
  event_id     bigint NOT NULL REFERENCES site.push_events(id) ON DELETE CASCADE,
  address_id   bigint NOT NULL REFERENCES site.push_addresses(id) ON DELETE CASCADE,
  status       text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'expired', 'held')),
  tries        smallint NOT NULL DEFAULT 0,
  next_at      timestamptz,
  last_error   text,
  done_at      timestamptz,
  held_until   timestamptz,
  PRIMARY KEY (event_id, address_id),
  CHECK ((status = 'held') = (held_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS push_address_deliveries_due_idx ON site.push_address_deliveries (next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS push_address_deliveries_held_idx ON site.push_address_deliveries (held_until) WHERE status = 'held';
CREATE INDEX IF NOT EXISTS push_address_deliveries_address_idx ON site.push_address_deliveries (address_id);

ALTER TABLE site.push_deliveries ADD COLUMN IF NOT EXISTS held_until timestamptz;
ALTER TABLE site.push_deliveries DROP CONSTRAINT IF EXISTS push_deliveries_status_check;
ALTER TABLE site.push_deliveries ADD CONSTRAINT push_deliveries_status_check
  CHECK (status IN ('pending', 'sent', 'failed', 'expired', 'held'));
ALTER TABLE site.push_deliveries DROP CONSTRAINT IF EXISTS push_deliveries_held_check;
ALTER TABLE site.push_deliveries ADD CONSTRAINT push_deliveries_held_check CHECK ((status = 'held') = (held_until IS NOT NULL));
CREATE INDEX IF NOT EXISTS push_deliveries_held_idx ON site.push_deliveries (held_until) WHERE status = 'held';

ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_kind_check;
ALTER TABLE site.push_events ADD CONSTRAINT push_events_kind_check
  CHECK (kind IN ('golive', 'announcement', 'dm', 'mention', 'report', 'summary'));
ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_source_check;
-- Each kind names exactly its own source.
ALTER TABLE site.push_events ADD CONSTRAINT push_events_source_check CHECK (
      (kind = 'golive') = (stream_id IS NOT NULL)
  AND (kind = 'announcement') = (announcement_id IS NOT NULL)
  AND (kind = 'report') = (report_id IS NOT NULL)
  AND (kind IN ('dm', 'mention', 'summary')) = (source_key IS NOT NULL)
  AND (kind IN ('dm', 'mention')) = (room_id IS NOT NULL)
  AND (source_key IS NULL OR char_length(source_key) <= 300)
  AND (room_id IS NULL OR char_length(room_id) <= 255));

COMMENT ON TABLE site.push_person IS
  'v184: a person''s own notification settings (quiet hours, their zone), the day''s test sends to their own addresses, the rooms on screen.';
COMMENT ON TABLE site.push_addresses IS
  'v184: a person''s own push address (an ntfy topic), used only after the code from a test was typed back; token encrypted, never sent out.';
COMMENT ON TABLE site.push_address_deliveries IS
  'v184: the send queue for people''s own push addresses (same lease as site.push_deliveries).';
COMMENT ON COLUMN site.push_deliveries.held_until IS
  'v184: a delivery held for quiet hours (status held) waits for the summary at this instant.';

INSERT INTO public.schema_migrations (version, note)
VALUES (184, 'web push slice 3: quiet hours (push_person, held deliveries, summary events); own push addresses (push_addresses + queue)')
ON CONFLICT DO NOTHING;

COMMIT;
