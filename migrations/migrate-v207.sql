-- v207: the site retries a failed subtitle upload itself, one piece at a time. Additive: one new
-- column with a default, nothing existing changes. Apply it BEFORE stream-api of this change is
-- deployed (its upsert and its retiming name the column).
--
-- stream.subtitle_tracks.failed_tries — how many uploads in a row failed for this piece and language
--   with the timing the row holds; 0 = the track is on the recording, or no line falls in it.
--   stream-api recording-subtitles.js writes it with every try: a post or a new timing that fails
--   sets 1; a retry that fails adds one; a written track sets 0. The retiming after each clock sweep
--   tries a piece again, by itself, when its count is 1 or 2 and its last try (written_at) was at
--   least six hours ago: three tries in all, then it stops until the transcript is posted again or
--   the clock places the recording differently.

BEGIN;

ALTER TABLE stream.subtitle_tracks ADD COLUMN IF NOT EXISTS failed_tries smallint NOT NULL DEFAULT 0;

INSERT INTO public.schema_migrations (version, note)
VALUES (207, 'stream.subtitle_tracks.failed_tries: a failed subtitle upload is retried by the site, piece by piece')
ON CONFLICT DO NOTHING;

COMMIT;
