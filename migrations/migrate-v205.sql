-- v205: what is said on stream is kept while the stream is live, and the bot's trace says what a
-- reply had. Additive: one new table, two new columns. Apply it BEFORE stream-api of this change is
-- deployed (its queries name them).
--
-- stream.live_lines — each line the live subtitles cut (stream-api captions.js: a line ends at
--   . ? or !, at 40 words, or at its source's `clear`), written while a stream is open. `source` is
--   the transcriber's source (mic, browser, discord, vm) and `label` the name it gave that source.
--   The stream's after-stream transcript (POST /recordings/subtitles, v202) deletes them in its own
--   transaction; with no such transcript they stay. Goes with its stream.
-- stream.bot_trace.said_lines — how many of those lines the reply was shown (NULL = not measured).
-- stream.bot_trace.picture — whether the reply carried a picture of the stream (NULL = not measured).

BEGIN;

CREATE TABLE IF NOT EXISTS stream.live_lines (
  id        bigserial PRIMARY KEY,
  stream_id text NOT NULL REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  source    text NOT NULL CONSTRAINT live_lines_source_check CHECK (source ~ '^[a-z0-9_-]{1,16}$'),
  label     text,
  starts_at timestamptz NOT NULL,
  ends_at   timestamptz NOT NULL,
  text      text NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_lines_stream ON stream.live_lines (stream_id, ends_at);

ALTER TABLE stream.bot_trace ADD COLUMN IF NOT EXISTS said_lines integer;
ALTER TABLE stream.bot_trace ADD COLUMN IF NOT EXISTS picture boolean;

INSERT INTO public.schema_migrations (version, note)
VALUES (205, 'Live lines kept while live; bot_trace said_lines and picture')
ON CONFLICT DO NOTHING;

COMMIT;
