-- v206: the after-stream checks run themselves, and a chat reader's stretch without its socket is a
-- recorded fact. Additive: two new tables, nothing existing changes. Apply it BEFORE stream-api of this
-- change is deployed (its checks and its /deliveries/record name them).
--
-- stream.stream_check_runs — the LAST run of the after-stream checks for each stream (stream-api
--   stream-checks.js): every 15 minutes while the stream is open, once after it ended (past the reopen
--   grace window), and again if it reopened and ended again. `final` = the run after the end;
--   `window_end` = the end it covered (a reopened stream's new end is a new final run). `results` =
--   [{ name, sentence, n }] per check: how many rows violated it (0 = passed), never a row's content.
--   `pushed` = the checks already pushed for this stream, so a failing check pushes once per stream.
--   Goes with its stream.
-- stream.reader_gaps — each stretch a platform's chat reader went without a subscribed socket while
--   a stream was live (stream-ingest platforms/*.js, through POST /deliveries/record on the path
--   reader/<platform>): from, to and why (our words, never a person's). Kept 90 days.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.stream_check_runs (
  stream_id  text PRIMARY KEY REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  ran_at     timestamptz NOT NULL,
  final      boolean NOT NULL,
  window_end timestamptz,
  results    jsonb NOT NULL,
  pushed     text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS stream.reader_gaps (
  id       bigserial PRIMARY KEY,
  platform text NOT NULL CONSTRAINT reader_gaps_platform_check CHECK (platform ~ '^[a-z0-9][a-z0-9._-]{0,47}$'),
  from_at  timestamptz NOT NULL,
  to_at    timestamptz NOT NULL,
  why      text,
  CONSTRAINT reader_gaps_order_check CHECK (to_at >= from_at)
);
CREATE INDEX IF NOT EXISTS idx_reader_gaps_to ON stream.reader_gaps (to_at);

INSERT INTO public.schema_migrations (version, note)
VALUES (206, 'After-stream check runs and reader gaps')
ON CONFLICT DO NOTHING;

COMMIT;
