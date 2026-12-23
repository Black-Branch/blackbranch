-- v203: a transcript line's speaker is the transcriber's own label. Additive: a wider check, nothing
-- existing changes (the three labels v202 allowed are labels like any other).
--
-- stream.transcript_lines.speaker — NULL = the streamer; otherwise the label the transcriber sent,
--   1 to 40 characters (stream-api recording-subtitles.js holds the same limit and refuses a blank
--   label or a control character before the row is written). Apply it BEFORE stream-api of this
--   change is deployed: a new label would otherwise fail the old check.

BEGIN;

ALTER TABLE stream.transcript_lines DROP CONSTRAINT IF EXISTS transcript_lines_speaker_check;
ALTER TABLE stream.transcript_lines ADD CONSTRAINT transcript_lines_speaker_check
  CHECK (char_length(speaker) BETWEEN 1 AND 40);

INSERT INTO public.schema_migrations (version, note)
VALUES (203, 'A transcript line''s speaker is any label of 1 to 40 characters')
ON CONFLICT DO NOTHING;

COMMIT;
