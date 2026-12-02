-- v185: who set the stream's title through the site (the Stream tab's Stream info card; ROADMAP 28).
--
--   site.stream_title_sets   one row per title the site sent to a platform for an admin: the
--                            platform, the words, the admin, when. Written by web just BEFORE the
--                            send (streamInfoServer.ts), so a title the site sent is always someone's.
--                            Read by the go-live announcement under an admin's own account
--                            (announce/announceWords.ts): a platform's title goes into that post only
--                            when the newest row with those words for that platform is that admin's.
--                            A title with no row (set on the platform itself, or a row pruned) is left
--                            out of such a post, so a lost or pruned row can only leave words out.
--                            Kept to the newest 50 per platform (pruned by the writer).
--
-- Nothing existing changes meaning. Idempotent: IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS site.stream_title_sets (
  id         bigserial PRIMARY KEY,
  platform   text NOT NULL CHECK (platform IN ('twitch', 'youtube', 'kick', 'streamplace')),
  title      text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 1000),
  matrix_id  text NOT NULL REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  set_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stream_title_sets_platform_idx ON site.stream_title_sets (platform, set_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS stream_title_sets_matrix_id_idx ON site.stream_title_sets (matrix_id);

COMMENT ON TABLE site.stream_title_sets IS
  'v185: a title the site sent to a platform (Stream info) and the admin it was sent for; an own-account go-live post carries a title only when its newest row is that admin''s.';

INSERT INTO public.schema_migrations (version, note)
VALUES (185, 'stream_title_sets: who set the stream title through the site (own-account announcements carry only that admin''s words)')
ON CONFLICT DO NOTHING;

COMMIT;
