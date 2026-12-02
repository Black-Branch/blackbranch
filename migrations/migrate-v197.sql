-- v197: what a platform tells the site about a ban made THERE, and a purge's list of what is left
-- to remove on Kick and YouTube (task 112).
--
-- site.platform_mod_events — one row per ban, timeout, unban or by-author removal that Twitch, Kick
-- or YouTube reported for a person the site knows (stream-api POST /chat/platform-delete, written
-- after a short settle so the echo of the site's own fan-out is matched and never recorded). The
-- row is the platform's fact: whose platform account, how long, who did it when the platform says.
-- Its record in Mod history is the site.mod_log row beside it (mod_log_id; actions platform_ban,
-- platform_timeout, platform_unban, platform_removed: never 'ban'/'timeout'/'unban', so a platform's
-- ban never becomes the site's standing — config/canonical-standing.mjs reads only those three).
-- A ban there is offered to moderators (Ban everywhere / Dismiss) until the site acts on the person
-- (any site ban, timeout or unban after it: read from site.mod_log, never stored twice) or a moderator
-- dismisses it (dismissed_by, dismissed_at, and a platform_ban_dismissed row in site.mod_log).
-- answered_at: stamped once by the moderators' poll when the offer can never come back (the site acted
-- on the person after it, or the platform lifted it), so the poll re-checks only the few nobody has
-- answered, however many events a year leaves (web platformEvents.ts). Mod history keeps every row.
-- Moderators only read it (web requireMod routes); nothing public names it. An identity merge moves
-- a loser's rows to the survivor (stream-api identity.js); "Delete my account" keeps them on the
-- erased-person row with no name and no platform id (platform_user_id NULL), never offered
-- (stream-api account-erase.js). An offer leaves the hold bar 7 days after the platform's event.
--
-- site.platform_purge_items — a purge's Kick and YouTube message ids, each once, with what became
-- of it. A press CLAIMS its share of them ('sending', tries + 1) in one locked statement before any
-- is sent, so two presses never send the same one; afterwards each is deleted, gone (the platform no
-- longer has it), failed (asked again by the next press) or, after 3 tries, stuck (final). A purge
-- says "25 of 61 removed"; Remove the rest takes the next ones, never one already removed.
-- site.platform_purge_calls — one row per delete CALL, written in the same claim before it is sent
-- (and before a second call as the broadcaster after a 403): append-only, so nothing overwrites a
-- count. Its YouTube rows of the last 24 hours are removals' share of the Data API's daily allowance
-- (web platformMod/purgeWork.ts). Both are pruned after 7 days by the purge itself.
--
-- Additive: three new tables, nothing existing changes. ORDER: apply BEFORE deploying the stream-api
-- and the web of task 112: both write these tables on ordinary paths (stream-api's identity merge and
-- "Delete my account" would fail without them; web's purge queues its list here). stream-api and web
-- may then go in either order. stream-ingest may go before or after stream-api: an older stream-api
-- ignores the new fields on a ban, timeout or removal (it does exactly what it did) and answers 404
-- to an unban, which has its own route (POST /chat/platform-unban) so it can never be taken for a ban;
-- a newer stream-api mirrors an older ingest's events as before and records nothing for them.

BEGIN;

CREATE TABLE IF NOT EXISTS site.platform_mod_events (
  id                  bigserial PRIMARY KEY,
  platform            text NOT NULL CHECK (platform IN ('twitch', 'kick', 'youtube')),
  kind                text NOT NULL CHECK (kind IN ('ban', 'timeout', 'unban', 'removed')),
  platform_user_id    text,
  canonical_id        text NOT NULL,
  username            text,
  duration_seconds    integer CHECK (duration_seconds IS NULL OR duration_seconds > 0),
  expires_at          timestamptz,
  by_platform_user_id text,
  by_name             text,
  platform_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  mod_log_id          bigint NOT NULL,
  dismissed_by        text,
  dismissed_at        timestamptz,
  answered_at         timestamptz,
  CHECK ((dismissed_by IS NULL) = (dismissed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS platform_mod_events_account_idx
  ON site.platform_mod_events (platform, platform_user_id, id DESC);
CREATE INDEX IF NOT EXISTS platform_mod_events_canonical_idx
  ON site.platform_mod_events (canonical_id, id DESC);
CREATE INDEX IF NOT EXISTS platform_mod_events_open_idx
  ON site.platform_mod_events (id DESC) WHERE dismissed_at IS NULL AND answered_at IS NULL AND kind IN ('ban', 'removed');

CREATE TABLE IF NOT EXISTS site.platform_purge_items (
  batch_id     uuid NOT NULL,
  platform     text NOT NULL CHECK (platform IN ('kick', 'youtube')),
  message_id   text NOT NULL,
  target_id    text NOT NULL,
  state        text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'deleted', 'gone', 'failed', 'stuck')),
  tries        smallint NOT NULL DEFAULT 0,
  attempted_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, platform, message_id)
);
CREATE INDEX IF NOT EXISTS platform_purge_items_created_idx
  ON site.platform_purge_items (created_at);

CREATE TABLE IF NOT EXISTS site.platform_purge_calls (
  id         bigserial PRIMARY KEY,
  platform   text NOT NULL CHECK (platform IN ('kick', 'youtube')),
  batch_id   uuid NOT NULL,
  message_id text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_purge_calls_at_idx ON site.platform_purge_calls (platform, at);

INSERT INTO public.schema_migrations (version, note)
VALUES (197, 'platform_mod_events (a ban made on a platform, offered to moderators) + platform_purge_items and platform_purge_calls (a purge continues where it stopped, within its share)')
ON CONFLICT DO NOTHING;

COMMIT;
