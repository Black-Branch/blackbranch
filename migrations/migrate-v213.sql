-- v213: a transcript says whether it is a translation. stream.transcripts.made_from is NULL for a
-- transcript the transcriber posted, and the language it was translated from for one the
-- after-stream pass made (stream-api after-stream-text.js). The site keeps a translation off YouTube
-- and replaces it when its source is posted again by this column, not by the install's translation
-- list of the day: with the list, switching a language off or changing the spoken language made the
-- next sweep post every past stream's translations to YouTube.
--
-- Backfill: until now only English was passed, into es, pt, fr and de; a passed English transcript
-- is one whose after_state is set. Those four beside one are its translations.

BEGIN;

ALTER TABLE stream.transcripts ADD COLUMN IF NOT EXISTS made_from text;

COMMENT ON COLUMN stream.transcripts.made_from IS
  'NULL: posted by the transcriber. Else the language this transcript was translated from by the after-stream pass (never written to YouTube; replaced when that language is posted again).';

UPDATE stream.transcripts t SET made_from = 'en'
 WHERE t.made_from IS NULL AND t.language IN ('es', 'pt', 'fr', 'de')
   AND EXISTS (SELECT 1 FROM stream.transcripts e
                WHERE e.stream_id = t.stream_id AND e.language = 'en' AND e.after_state IS NOT NULL);

INSERT INTO public.schema_migrations (version, note)
VALUES (213, 'stream.transcripts.made_from: a translation names its source (backfilled en for es/pt/fr/de of a passed English transcript)')
ON CONFLICT DO NOTHING;

COMMIT;
