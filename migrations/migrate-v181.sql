-- v181: the go-live event and the announcements posted from it (ROADMAP 29b).
--
--   stream.go_live_events  ONE row per stream that went live, written by stream-api (go-live.js) when a
--                          session opens. A session that opens within an hour of the last one's end is
--                          the same stream: it gets no row. The primary key is what makes a retried or
--                          repeated start, or any restart, unable to make a second one. Features that act
--                          on "the stream went live" read this table (the announcement below; Web Push
--                          later), each keeping its own state.
--   site.announcements     each post the website makes in the announcements room (web/app/lib/announce/):
--                          the go-live post (stream_id, at most one per event), an admin's announcement
--                          (request_key: one per press, so a repeated send is the same post) and a Test.
--                          Pending rows are the queue (a restart resumes them); the body is stored at the
--                          first try, so every retry posts the same text under the same transaction id.
--                          `skipped` records a go-live the settings said not to post.
--
-- Idempotent: CREATE … IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS stream.go_live_events (
  stream_id   text PRIMARY KEY REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site.announcements (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('golive', 'manual', 'test')),
  stream_id    text UNIQUE REFERENCES stream.go_live_events(stream_id) ON DELETE CASCADE,
  request_key  text UNIQUE CHECK (request_key IS NULL OR char_length(request_key) BETWEEN 8 AND 64),
  room_id      text,
  body         text CHECK (body IS NULL OR char_length(body) <= 4000),
  ping         boolean NOT NULL DEFAULT false,
  status       text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'dropped')),
  tries        smallint NOT NULL DEFAULT 0,
  last_error   text,
  event_id     text,
  next_at      timestamptz,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz,
  CHECK ((kind = 'golive') = (stream_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS announcements_due_idx ON site.announcements (next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS announcements_created_idx ON site.announcements (created_at DESC);

COMMENT ON TABLE stream.go_live_events IS
  'One row per stream that went live (v181, stream-api go-live.js); a session opening within an hour of the last one''s end has none.';
COMMENT ON TABLE site.announcements IS
  'Posts in the announcements room (v181, web announce/): go-live (one per event), admin announcements (one per request_key), tests. Pending rows are the queue.';

INSERT INTO public.schema_migrations (version, note)
VALUES (181, 'go-live event + announcements: stream.go_live_events, site.announcements')
ON CONFLICT DO NOTHING;

COMMIT;
