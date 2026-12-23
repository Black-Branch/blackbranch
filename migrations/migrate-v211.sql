-- v211: a stream's sound print, and a recording's first frame as measured by its sound (vault
-- briefs/stream-timing-design-2026-12-18.md, "The print and the hearing"). Additive: one new table and
-- new columns; nothing existing changes. Apply it BEFORE stream-api and web of this change are
-- deployed (both name the columns).
--
-- stream.sound_prints — what the transcriber sent of a stream's programme sound (POST
--   /recordings/print): the level of every 10 ms as one of 16 steps (stream-api sound-print.js).
--   One row per stream; a second post replaces it whole. Deleted with the stream's session, as its
--   kept transcript is.
--   rate     values a second (100).
--   starts   each piece's first value, epoch seconds on the sender's clock, in time order.
--   counts   each piece's number of values, beside `starts`.
--   packed   every value of every piece in order, two a byte, the first in the high four bits.
-- stream.recording_pieces.first_frame_at (kept unused since v201) — now written: the recording's first
--   frame on the stream's clock as MEASURED. NULL = not measured: the clock works it out from the
--   reported start and the platform's figure, as before.
-- stream.recording_pieces.first_frame_by — how it was measured: 'sound' (the recording heard against
--   the print). NULL with first_frame_at.
-- stream.recording_pieces.first_frame_margin_s — how sure, in seconds either way. NULL with
--   first_frame_at.
-- stream.recording_pieces.hearing_tries — how many times the recording has been heard without being
--   placed; held to a few, set back to 0 when the print or the recording's reported times change.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.sound_prints (
  stream_id   text PRIMARY KEY REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  rate        smallint NOT NULL,
  starts      double precision[] NOT NULL,
  counts      integer[] NOT NULL,
  packed      bytea NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS first_frame_by text;
ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS first_frame_margin_s real;
ALTER TABLE stream.recording_pieces ADD COLUMN IF NOT EXISTS hearing_tries smallint NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recording_pieces_first_frame_by_check') THEN
    ALTER TABLE stream.recording_pieces ADD CONSTRAINT recording_pieces_first_frame_by_check
      CHECK (first_frame_by IS NULL OR first_frame_by IN ('sound'));
  END IF;
END $$;

INSERT INTO public.schema_migrations (version, note)
VALUES (211, 'stream.sound_prints; stream.recording_pieces.first_frame_by/first_frame_margin_s/hearing_tries: recordings placed by their sound')
ON CONFLICT DO NOTHING;

COMMIT;
