-- v201: past streams on the wall clock. Additive: new columns, a wider platform check, and one NOT NULL
-- dropped. Apply it BEFORE stream-api and web of this change are deployed (their queries name the
-- new columns).
--
-- stream.sessions — the stream signal, when it started and ended:
--   signal_started_at, signal_ended_at  the moments; NULL = not known (yet).
--   signal_from  'encoder' (the streaming software said so: stream-api obs.js → stream-clock.js) or
--                'platform' (no encoder: the earliest reported start and the latest reported end of
--                the stream's recordings).
-- stream.recording_pieces — each platform's own word on a recording:
--   reported_start_at, reported_end_at  when the platform says the recording started and ended;
--                NULL = it has not said (Twitch reports no end).
--   unsure       the recording's start plus its length misses the reported end by more than 10 s
--                (config/stream-clock.mjs `unsure`): placed by its start alone, never silently trusted.
--   platform     'twitch' joins: Twitch's past broadcasts (stream-api stream-clock.js).
--   first_frame_at  no longer written or read: a recording's first frame is its reported start minus
--                its platform's start figure (config/stream-clock.mjs), worked out where it is read, so
--                a new figure re-times everything. Kept (nullable) for one release; a later migration
--                drops it.
-- Back-fill: a PeerTube piece's first frame was PeerTube's own session start (figure 0), so it is its
-- reported start. YouTube pieces were placed at the stream's start, which is not YouTube's word: they
-- keep it, marked unsure, until stream-api's clock sweep asks YouTube.

BEGIN;

ALTER TABLE stream.sessions ADD COLUMN IF NOT EXISTS signal_started_at timestamptz;
ALTER TABLE stream.sessions ADD COLUMN IF NOT EXISTS signal_ended_at timestamptz;
ALTER TABLE stream.sessions ADD COLUMN IF NOT EXISTS signal_from text;
ALTER TABLE stream.sessions DROP CONSTRAINT IF EXISTS sessions_signal_from_check;
ALTER TABLE stream.sessions ADD CONSTRAINT sessions_signal_from_check CHECK (signal_from IN ('encoder', 'platform'));

ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS reported_start_at timestamptz;
ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS reported_end_at timestamptz;
ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS unsure boolean NOT NULL DEFAULT false;
ALTER TABLE stream.recording_pieces ALTER COLUMN first_frame_at DROP NOT NULL;
ALTER TABLE stream.recording_pieces DROP CONSTRAINT IF EXISTS recording_pieces_platform_check;
ALTER TABLE stream.recording_pieces ADD CONSTRAINT recording_pieces_platform_check
  CHECK (platform IN ('peertube', 'youtube', 'twitch'));

UPDATE stream.recording_pieces SET reported_start_at = first_frame_at
 WHERE platform = 'peertube' AND reported_start_at IS NULL AND first_frame_at IS NOT NULL;
-- YouTube pieces keep their place (the stream's start) until YouTube is asked, marked unsure: it is
-- not YouTube's word. stream-api's clock sweep writes the same for a stream it has no YouTube key for.
UPDATE stream.recording_pieces SET reported_start_at = first_frame_at, unsure = true
 WHERE platform = 'youtube' AND reported_start_at IS NULL AND first_frame_at IS NOT NULL;

INSERT INTO public.schema_migrations (version, note)
VALUES (201, 'Past streams on the wall clock: the stream signal, each recording''s reported start and end, unsure')
ON CONFLICT DO NOTHING;

COMMIT;
