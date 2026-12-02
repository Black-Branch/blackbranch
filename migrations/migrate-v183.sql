-- v183: notifications on people's devices, slice 2 (ROADMAP 29a; web/app/lib/push/): a direct
-- message, a mention in a room, and (moderators) a new report.
--
--   site.push_subscriptions  three more kinds a device may take: dm, mention, report. A device that
--                            takes dm or mention has a Matrix pusher at its homeserver: the pushkey
--                            the site minted for it (encrypted like the Matrix tokens, and its hash —
--                            how the push gateway finds the device), and the Matrix device the pusher
--                            was set from. viewing_rooms / viewing_until: the rooms this device has on
--                            screen right now (the page says so while it is visible), so a message in
--                            that room does not also arrive as a notification.
--   site.push_events         one per new report (report_id), and one per Matrix notification per
--                            device (source_key 'mx:<device>:<event id>' — the homeserver may call the
--                            gateway twice for one event; the second makes nothing), with the room
--                            it is about.
--
-- Nothing existing changes meaning: the old kinds and their rows stay as they are.
-- Idempotent: ADD COLUMN IF NOT EXISTS; constraints dropped and re-added by name.
BEGIN;

ALTER TABLE site.push_subscriptions
  ADD COLUMN IF NOT EXISTS matrix_pushkey       text,
  ADD COLUMN IF NOT EXISTS matrix_pushkey_hash  text,
  ADD COLUMN IF NOT EXISTS pusher_device        text,
  ADD COLUMN IF NOT EXISTS viewing_rooms        text[],
  ADD COLUMN IF NOT EXISTS viewing_until        timestamptz;
ALTER TABLE site.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_kinds_check;
ALTER TABLE site.push_subscriptions ADD CONSTRAINT push_subscriptions_kinds_check
  CHECK (kinds <@ ARRAY['golive', 'announcement', 'dm', 'mention', 'report']::text[]);
ALTER TABLE site.push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_pushkey_check;
ALTER TABLE site.push_subscriptions ADD CONSTRAINT push_subscriptions_pushkey_check
  CHECK ((matrix_pushkey IS NULL) = (matrix_pushkey_hash IS NULL)
     AND (matrix_pushkey_hash IS NULL OR char_length(matrix_pushkey_hash) = 43)
     AND (viewing_rooms IS NULL OR cardinality(viewing_rooms) <= 8));
CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_pushkey_idx ON site.push_subscriptions (matrix_pushkey_hash)
  WHERE matrix_pushkey_hash IS NOT NULL;

ALTER TABLE site.push_events
  ADD COLUMN IF NOT EXISTS report_id   bigint REFERENCES site.reports(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS source_key  text,
  ADD COLUMN IF NOT EXISTS room_id     text;
CREATE UNIQUE INDEX IF NOT EXISTS push_events_report_idx ON site.push_events (report_id);
CREATE UNIQUE INDEX IF NOT EXISTS push_events_source_idx ON site.push_events (source_key);
ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_kind_check;
ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_check;
ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_check1;
ALTER TABLE site.push_events DROP CONSTRAINT IF EXISTS push_events_source_check;
ALTER TABLE site.push_events ADD CONSTRAINT push_events_kind_check
  CHECK (kind IN ('golive', 'announcement', 'dm', 'mention', 'report'));
-- Each kind names exactly its own source.
ALTER TABLE site.push_events ADD CONSTRAINT push_events_source_check CHECK (
      (kind = 'golive') = (stream_id IS NOT NULL)
  AND (kind = 'announcement') = (announcement_id IS NOT NULL)
  AND (kind = 'report') = (report_id IS NOT NULL)
  AND (kind IN ('dm', 'mention')) = (source_key IS NOT NULL)
  AND (kind IN ('dm', 'mention')) = (room_id IS NOT NULL)
  AND (source_key IS NULL OR char_length(source_key) <= 300)
  AND (room_id IS NULL OR char_length(room_id) <= 255));

COMMENT ON COLUMN site.push_subscriptions.matrix_pushkey IS
  'v183: the Matrix pusher''s pushkey, encrypted like the Matrix tokens; NULL = no pusher (no dm/mention kind).';
COMMENT ON COLUMN site.push_subscriptions.matrix_pushkey_hash IS
  'v183: sha256 (base64url) of the pushkey — how the push gateway finds the device; unknown = rejected.';

INSERT INTO public.schema_migrations (version, note)
VALUES (183, 'web push slice 2: dm, mention, report kinds; Matrix pusher per device; report and Matrix events')
ON CONFLICT DO NOTHING;

COMMIT;
