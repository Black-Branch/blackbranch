-- v210: a kept transcript's reading text, made beside the spoken one, and the after-stream pass's
-- state. Additive: new columns only, nothing existing changes. Apply it BEFORE stream-api and web of
-- this change are deployed (both name the columns).
--
-- stream.transcript_lines.reading_text — the line as it is read: the spoken words with fillers,
--   stutters and dropped restarts left out, punctuation and capitals fixed (stream-api
--   after-stream-text.js; never a word added, replaced or moved). NULL = not edited: `text` is shown.
--   '' = no word of the line is kept: the line is not shown. `text` and `word_starts` stay as spoken.
-- stream.transcript_lines.reading_starts — the kept words' starts, ms after the line's start, as
--   word_starts is; NULL when the line has no word_starts.
-- stream.transcripts.after_state — the after-stream pass of an English transcript: 'reading',
--   'translating', 'done'. NULL (every row before this) = never passed.
-- stream.transcripts.after_spent_usd — what the pass has spent on the model so far, at the
--   install's prices (held to captions.afterCapUsd).

BEGIN;

ALTER TABLE stream.transcript_lines ADD COLUMN IF NOT EXISTS reading_text text;
ALTER TABLE stream.transcript_lines ADD COLUMN IF NOT EXISTS reading_starts integer[];
ALTER TABLE stream.transcripts ADD COLUMN IF NOT EXISTS after_state text;
ALTER TABLE stream.transcripts ADD COLUMN IF NOT EXISTS after_spent_usd numeric NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transcripts_after_state_check') THEN
    ALTER TABLE stream.transcripts ADD CONSTRAINT transcripts_after_state_check
      CHECK (after_state IS NULL OR after_state IN ('reading', 'translating', 'done'));
  END IF;
END $$;

INSERT INTO public.schema_migrations (version, note)
VALUES (210, 'stream.transcript_lines.reading_text/reading_starts, stream.transcripts.after_state/after_spent_usd: the after-stream reading text and translations')
ON CONFLICT DO NOTHING;

COMMIT;
