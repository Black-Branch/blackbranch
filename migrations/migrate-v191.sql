-- v191: the forum mirror carries pictures and files, emoji, reactions and replies (task 78; web
-- app/lib/forumMirror/, the bridge's relay install/ooye/forum.js).
--
--   site.forum_mirror_parts      the further Matrix events of ONE Discord message: a Discord message
--                                with words and several files becomes the site's own family — the
--                                first file (captioned with the words) is the item's event, each
--                                later file is a part here. A delete removes the item AND its parts.
--   site.forum_mirror_reactions  one row per mirrored reaction. 'out' (a site reaction → the bot's
--                                own reaction on Discord, standing for every site reactor: the bot's
--                                is removed only when the LAST site reactor of that emoji takes
--                                theirs back); 'in' (a Discord reaction → an m.reaction by the
--                                reactor's bridge account). Words-free: an emoji is a key (a Unicode
--                                emoji; n:<name>, a site emote; c:<Discord emoji id>:<name>), people
--                                are ids. `sender_matrix_id` (the site reactor) is blanked by an account
--                                deletion, whose erase first queues the removal of their reactions.
--
-- Nothing existing changes meaning: the queue's op check only gains two kinds. Idempotent: IF NOT EXISTS /
-- ON CONFLICT / a dropped-and-made-again check.
BEGIN;

CREATE TABLE IF NOT EXISTS site.forum_mirror_parts (
  id              bigserial PRIMARY KEY,
  item_id         bigint NOT NULL REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE,
  ordinal         integer NOT NULL CHECK (ordinal >= 1),
  matrix_event_id text NOT NULL UNIQUE,
  removed_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, ordinal)
);

CREATE TABLE IF NOT EXISTS site.forum_mirror_reactions (
  id              bigserial PRIMARY KEY,
  item_id         bigint NOT NULL REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE,
  direction       text NOT NULL CHECK (direction IN ('out', 'in')),
  emoji_key       text NOT NULL CHECK (length(emoji_key) BETWEEN 1 AND 300),
  -- 'out': the site reaction event and who made it; 'in': the event the mirror wrote and the
  -- bridge account it wrote it as, and the Discord person.
  site_event_id   text UNIQUE,
  sender_matrix_id text,
  written_as      text,
  discord_user_id text CHECK (discord_user_id ~ '^[0-9]{17,20}$'),
  removed_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (direction = 'in' OR discord_user_id IS NULL),
  CHECK (direction = 'out' OR discord_user_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS forum_mirror_reactions_item_idx ON site.forum_mirror_reactions (item_id, direction, emoji_key) WHERE removed_at IS NULL;
-- One live Discord reaction per person per emoji per message (Discord's own rule).
CREATE UNIQUE INDEX IF NOT EXISTS forum_mirror_reactions_in_once ON site.forum_mirror_reactions (item_id, discord_user_id, emoji_key) WHERE direction = 'in' AND removed_at IS NULL;
-- An account deletion finds the person's reactions.
CREATE INDEX IF NOT EXISTS forum_mirror_reactions_sender_idx ON site.forum_mirror_reactions (sender_matrix_id) WHERE sender_matrix_id IS NOT NULL;

-- The files the bridge copied from Discord onto this homeserver (the second seat's M1): each one's
-- address, the message holding it, and its removal. A redaction removes an event, never its file:
-- when the message goes (or a send failed after its upload, or no message holds an upload), the
-- file is deleted through the homeserver's admin media API, and the row says `purged` only once
-- the homeserver confirmed it. Words-free: an address, ids and a size. The bytes also count toward
-- the hour's budget (below).
CREATE TABLE IF NOT EXISTS site.forum_mirror_media (
  mxc             text PRIMARY KEY CHECK (mxc ~ '^mxc://[^/[:space:]]+/[A-Za-z0-9_-]+$'),
  item_id         bigint REFERENCES site.forum_mirror_items(id) ON DELETE SET NULL,
  -- The event that shows it (the item's own, or one of its parts).
  matrix_event_id text,
  source_key      text NOT NULL CHECK (length(source_key) BETWEEN 1 AND 300),
  discord_user_id text CHECK (discord_user_id ~ '^[0-9]{17,20}$'),
  bytes           bigint NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  -- byhand: the three facts a delete needs did not all agree (the site's own record, the
  -- homeserver's word that the bridge uploaded it, nothing else on the site using it): never deleted
  -- by the mirror, listed for an admin with the reason.
  state           text NOT NULL DEFAULT 'kept' CHECK (state IN ('kept', 'purge', 'purged', 'byhand')),
  reason          text CHECK (char_length(reason) <= 300),
  tries           integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  next_at         timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  purged_at       timestamptz
);
CREATE INDEX IF NOT EXISTS forum_mirror_media_purge_idx ON site.forum_mirror_media (next_at) WHERE state = 'purge';
CREATE INDEX IF NOT EXISTS forum_mirror_media_hour_idx ON site.forum_mirror_media (created_at);
CREATE INDEX IF NOT EXISTS forum_mirror_media_item_idx ON site.forum_mirror_media (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS forum_mirror_media_key_idx ON site.forum_mirror_media (source_key);

-- The owner's choices for files from Discord (the second seat's M2, M3): whether to copy them at
-- all (on: as a linked channel, whose bridge already copies every file), and how many bytes an hour,
-- in total and from one Discord author (past it a file stays on Discord, named by the line).
ALTER TABLE site.forum_mirror ADD COLUMN IF NOT EXISTS carry_discord_files boolean NOT NULL DEFAULT true;
ALTER TABLE site.forum_mirror ADD COLUMN IF NOT EXISTS discord_bytes_hour bigint NOT NULL DEFAULT 524288000 CHECK (discord_bytes_hour >= 0);
ALTER TABLE site.forum_mirror ADD COLUMN IF NOT EXISTS discord_bytes_author_hour bigint NOT NULL DEFAULT 52428800 CHECK (discord_bytes_author_hour >= 0);

-- The mirror's queue takes the reactions' two kinds of job (a reaction, and its removal).
ALTER TABLE site.forum_mirror_jobs DROP CONSTRAINT IF EXISTS forum_mirror_jobs_op_check;
ALTER TABLE site.forum_mirror_jobs ADD CONSTRAINT forum_mirror_jobs_op_check
  CHECK (op IN ('post', 'comment', 'edit', 'delete', 'retitle', 'react', 'unreact'));

INSERT INTO public.schema_migrations (version, note)
VALUES (191, 'forum mirror: parts (one Discord message, several events) and reactions, both ways')
ON CONFLICT DO NOTHING;

COMMIT;
