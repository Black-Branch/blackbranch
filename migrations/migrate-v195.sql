-- v195: the stream timer saves WHO paused it and when its running stretch began (task 110, fix round).
--
-- The owner's rule for a night: "if I say I want the stream to end at 2am then the dot on the bar
-- reaches the end and the timer hits 0 (if completely paid) at 2am." Two things moved that end and
-- lived only in stream-api's memory, so a restart lost them:
--
--   paused_by      who holds the clock paused: 'hand' (the Mod Panel, the `/timer` command, a
--                  reset), 'liveness' (the dropped-stream watchdog, night-liveness.js) or 'scene'
--                  (the plain countdown's pause scene); NULL while it runs. The watchdog resumes a
--                  night only when the pause is its own, and it used to know that from an
--                  in-memory flag: a night it paused stayed frozen after a restart, even once the
--                  stream was back, until someone pressed Play.
--   running_since  when the current running stretch began; NULL while paused. A running night now
--                  counts the time stream-api was down (the stored updated_at is the anchor the
--                  row's numbers are true at, and stream-api writes it from its own clock), and the
--                  watchdog's refund of time the stream was off the air is bounded by how long the
--                  clock ran since this instant, so it can reach back across a restart exactly as
--                  far as the clock ran, never twice.
--
-- Additive: two nullable columns and a CHECK. The existing row: both NULL. stream-api reads a NULL
-- owner as "nobody's": a night paused before this migration is resumed only by Play, as before,
-- and a NULL running_since falls back to the stored anchor.
--
-- 🔴 ORDER: apply BEFORE deploying the stream-api of task 110b (its every save writes both columns;
-- without them each save fails and the timer row is never updated). The stream-api before it never
-- names the new columns (its UPDATE lists its own, its SELECT * ignores extras) and keeps working
-- on this schema. The NEW stream-api refuses to start on a database without these columns: it exits
-- non-zero at start-up with one line naming this file, before it listens or takes a payment.
--
-- 🔴 ROLLBACK HAZARD (task 110b review): the stream-api before task 110b never writes either column,
-- so after a rollback to it they keep whatever the new code last wrote. Rolled forward again, the new
-- code reads them as true: a stale paused_by = 'liveness' under a pause the owner pressed by hand
-- while the old code ran lets the watchdog resume that hand pause, and a stale running_since (older
-- than the stretch the old code last started) lets the next refund reach back past that stretch, over
-- time the clock never counted. So, after a rollback and BEFORE rolling forward, clear both:
--   UPDATE stream.timer_state SET paused_by = NULL, running_since = NULL WHERE id = 1;
-- (NULL reads as "nobody's pause", resumed only by Play, and "the stretch began at the stored anchor".)

BEGIN;

ALTER TABLE stream.timer_state ADD COLUMN IF NOT EXISTS paused_by TEXT;
ALTER TABLE stream.timer_state ADD COLUMN IF NOT EXISTS running_since TIMESTAMPTZ;

ALTER TABLE stream.timer_state DROP CONSTRAINT IF EXISTS timer_state_paused_by_check;
ALTER TABLE stream.timer_state ADD CONSTRAINT timer_state_paused_by_check
  CHECK (paused_by IS NULL OR paused_by IN ('hand', 'liveness', 'scene'));

COMMENT ON COLUMN stream.timer_state.paused_by IS
  'v195: who holds the clock paused (hand | liveness | scene); NULL while it runs.';
COMMENT ON COLUMN stream.timer_state.running_since IS
  'v195: when the current running stretch began; NULL while paused. Bounds the liveness refund.';

INSERT INTO public.schema_migrations (version, note)
VALUES (195, 'stream.timer_state.paused_by/running_since: a pause owner and a running stretch that survive a restart')
ON CONFLICT DO NOTHING;

COMMIT;
