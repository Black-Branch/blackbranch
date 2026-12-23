-- v214: the radio's and the terminal's tables go. The Radio tab and the terminal were
-- removed from the product on 2026-11-08 (ADR 0146); nothing has read or written these tables since.
-- The owner's decision (2026-12-21): remove the leftovers. On production their rows are kept only
-- by the nightly database dumps taken before this ran.
--   stream.radio_tracks  (v58)   songs and DJ segments, with its id sequence
--   site.radio_likes     (v91)   signed-in likes of a track
--   site.term_accounts, site.term_files (v131), site.term_usage (v132), site.term_snapshots (v133)
-- IF EXISTS: an install that never had them ends the same as one that did. Children before parents,
-- so no CASCADE can reach anything else.

BEGIN;

DROP TABLE IF EXISTS site.term_snapshots;
DROP TABLE IF EXISTS site.term_files;
DROP TABLE IF EXISTS site.term_accounts;
DROP TABLE IF EXISTS site.term_usage;
DROP TABLE IF EXISTS site.radio_likes;
DROP TABLE IF EXISTS stream.radio_tracks;

INSERT INTO public.schema_migrations (version, note)
VALUES (214, 'drop the removed radio and terminal tables: stream.radio_tracks, site.radio_likes, site.term_accounts, site.term_files, site.term_snapshots, site.term_usage')
ON CONFLICT DO NOTHING;

COMMIT;
