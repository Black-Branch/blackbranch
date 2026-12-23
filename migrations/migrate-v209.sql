-- v209: a kept transcript line keeps when each of its words started. Additive: one new nullable
-- column, nothing existing changes. Apply it BEFORE stream-api and web of this change are deployed
-- (stream-api's insert and web's transcript read name the column).
--
-- stream.transcript_lines.word_starts — one entry per whitespace-separated word of the line's text,
--   each the word's start in ms after the line's own start (starts_at), non-decreasing, none past
--   the line's end. NULL = the sender did not give them, or what it gave did not fit the line
--   (stream-api recording-subtitles.js keeps the line and drops the times). A replay shows the
--   line's words as they were said from these.

BEGIN;

ALTER TABLE stream.transcript_lines ADD COLUMN IF NOT EXISTS word_starts integer[];

INSERT INTO public.schema_migrations (version, note)
VALUES (209, 'stream.transcript_lines.word_starts: each word''s start in a kept transcript line')
ON CONFLICT DO NOTHING;

COMMIT;
