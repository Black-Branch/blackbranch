-- v212: a recording's first frame is measured or absent, never left over. Before v201,
-- stream.recording_pieces.first_frame_at held the first frame as worked out then (YouTube's reported
-- start, give or take); v201 stopped reading it but kept the values. v211 made the column mean "the
-- first frame as MEASURED" (first_frame_by says how), so those old values read as measurements: on
-- production, 45 YouTube pieces were placed 13 to 147 s off by the first sweep after v211's code
-- started (2026-12-18 18:50 PST), until they were cleared by hand. This clears any such value on
-- every install and holds the first frame and how it was found together from now on. Apply it before or after the code
-- of v211; it only removes values the code must not read.

BEGIN;

UPDATE stream.recording_pieces SET first_frame_at = NULL, first_frame_margin_s = NULL
 WHERE first_frame_by IS NULL AND (first_frame_at IS NOT NULL OR first_frame_margin_s IS NOT NULL);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recording_pieces_first_frame_measured_check') THEN
    ALTER TABLE stream.recording_pieces ADD CONSTRAINT recording_pieces_first_frame_measured_check
      CHECK ((first_frame_at IS NULL) = (first_frame_by IS NULL));
  END IF;
END $$;

INSERT INTO public.schema_migrations (version, note)
VALUES (212, 'stream.recording_pieces: first_frame_at only with first_frame_by (pre-v201 values cleared)')
ON CONFLICT DO NOTHING;

COMMIT;
