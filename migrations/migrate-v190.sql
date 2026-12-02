-- v190: no per-person lifetime support total (task 81, k 2026-11-11).
--
-- 🔴 ORDER: deploy stream-api at the task-81 code FIRST and confirm it runs (journal: "[Refresh]
-- Aggregates updated", no error), THEN apply v190. An older stream-api on this schema drops every
-- platform chat line (its POST /chat reads user_stats.support). No rollback of stream-api past
-- v190 without re-adding both columns first (support numeric NOT NULL DEFAULT 0, support_tier text).
--
--   stream.user_stats.support       a person's whole ledger, summed for ever (aggregates.js)
--   stream.user_stats.support_tier  its percentile rank: None / Supporter / Contributor / Patron /
--                                   Blessing
--
-- The site no longer shows or uses either: no tier on a card, profile, command or the bot's
-- knowledge, no ranking of people by money. stream.support_events (one row per payment and per
-- reversal) is untouched and is the only money memory; a figure over it is summed where it is
-- needed, for a stated window (a stream, a night). No replacement cache.
--
-- Contract step: apply AFTER stream-api runs code that neither reads nor writes these columns
-- (support has DEFAULT 0, so that code's inserts work before this runs). stream-ingest and web
-- never read them directly.

BEGIN;

ALTER TABLE stream.user_stats DROP COLUMN IF EXISTS support_tier;
ALTER TABLE stream.user_stats DROP COLUMN IF EXISTS support;

INSERT INTO public.schema_migrations (version, note)
VALUES (190, 'user_stats: drop the lifetime support total and the support tier ranked from it; the ledger is the only money memory')
ON CONFLICT DO NOTHING;

COMMIT;
