-- v188: the forum mirror — one site forum paired two ways with one Discord forum channel
-- (ROADMAP 29d option A; web app/lib/forumMirror/, the bridge's relay install/ooye/forum.js).
--
--   site.forum_mirror        ONE row (id 1): the pairing an admin set on Admin Panel › Site › Discord
--                            (the Discord forum channel and its server, the panel's forum room, the
--                            tag mapping), its switch (OFF by default, on a fresh install too), a
--                            moderator's pause (paused_at/by: everything waits until resumed), the
--                            two read positions (the room's /messages token, the bridge's event
--                            number) and when this pairing began (nothing older is ever mirrored).
--   site.forum_mirror_items  one row per mirrored post or comment: the site event ↔ the Discord
--                            message (a post's Discord message id IS its thread id; the webhook
--                            that wrote a site copy, so it can be removed after a new one), which side it
--                            came FROM (an echo of a row is never sent back), and when it was removed.
--   site.forum_mirror_jobs   one row per thing to mirror, per source event (UNIQUE: a second read of
--                            the same event is the same job): its state, the fixed sentence that says
--                            why it was not mirrored, its tries. Mods read the failures from here.
--                            Kept 30 days (pruned by the mirror).
--   site.forum_mirror_faces  a random key per site author whose post was mirrored: the address
--                            Discord fetches that person's picture from (no key, no picture).
--
-- Nothing existing changes meaning. Idempotent: IF NOT EXISTS / ON CONFLICT.
BEGIN;

CREATE TABLE IF NOT EXISTS site.forum_mirror (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled            boolean NOT NULL DEFAULT false,
  discord_guild_id   text CHECK (discord_guild_id ~ '^[0-9]{17,20}$'),
  discord_channel_id text CHECK (discord_channel_id ~ '^[0-9]{17,20}$'),
  room_row_id        integer REFERENCES site.community_rooms(id) ON DELETE SET NULL,
  tag_map            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tag_map) = 'array'),
  out_cursor         text,
  in_cursor          bigint NOT NULL DEFAULT 0 CHECK (in_cursor >= 0),
  paired_at          timestamptz,
  paused_at          timestamptz,
  paused_by          text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         text
);
INSERT INTO site.forum_mirror (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS site.forum_mirror_items (
  id                 bigserial PRIMARY KEY,
  kind               text NOT NULL CHECK (kind IN ('post', 'comment')),
  origin             text NOT NULL CHECK (origin IN ('site', 'discord')),
  post_id            bigint REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE,
  matrix_room_id     text NOT NULL,
  matrix_event_id    text NOT NULL UNIQUE,
  discord_thread_id  text NOT NULL CHECK (discord_thread_id ~ '^[0-9]{17,20}$'),
  discord_message_id text NOT NULL UNIQUE CHECK (discord_message_id ~ '^[0-9]{17,20}$'),
  discord_webhook_id text CHECK (discord_webhook_id ~ '^[0-9]{17,20}$'),
  content            jsonb,
  removed_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'post') = (post_id IS NULL)),
  CHECK (kind = 'comment' OR discord_message_id = discord_thread_id)
);
CREATE INDEX IF NOT EXISTS forum_mirror_items_post_idx ON site.forum_mirror_items (post_id);

CREATE TABLE IF NOT EXISTS site.forum_mirror_jobs (
  id          bigserial PRIMARY KEY,
  direction   text NOT NULL CHECK (direction IN ('out', 'in')),
  op          text NOT NULL CHECK (op IN ('post', 'comment', 'edit', 'delete', 'retitle')),
  source_key  text NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 300),
  payload     jsonb NOT NULL,
  state       text NOT NULL DEFAULT 'waiting'
              CHECK (state IN ('waiting', 'done', 'skipped', 'filtered', 'banned', 'limited', 'refused', 'failed', 'unsure')),
  reason      text CHECK (char_length(reason) <= 300),
  tries       integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  next_at     timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  UNIQUE (direction, source_key)
);
CREATE INDEX IF NOT EXISTS forum_mirror_jobs_waiting_idx ON site.forum_mirror_jobs (next_at, id) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS forum_mirror_jobs_created_idx ON site.forum_mirror_jobs (created_at);

CREATE TABLE IF NOT EXISTS site.forum_mirror_faces (
  matrix_id  text PRIMARY KEY REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  face_key   text NOT NULL UNIQUE CHECK (face_key ~ '^[A-Za-z0-9_-]{32}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE site.forum_mirror IS
  'v188: the forum mirror''s one pairing (a site forum ↔ a Discord forum channel), its switch (off by default) and read positions.';
COMMENT ON TABLE site.forum_mirror_items IS
  'v188: one row per mirrored post or comment (site event ↔ Discord message) with the side it came from; an echo is never sent back.';
COMMENT ON TABLE site.forum_mirror_jobs IS
  'v188: one row per source event to mirror, its state and the fixed reason it was not mirrored; kept 30 days.';
COMMENT ON TABLE site.forum_mirror_faces IS
  'v188: the random key Discord fetches a mirrored site author''s picture by.';

INSERT INTO public.schema_migrations (version, note)
VALUES (188, 'forum mirror: a site forum paired two ways with a Discord forum channel (pairing, items, jobs, faces)')
ON CONFLICT DO NOTHING;

COMMIT;
