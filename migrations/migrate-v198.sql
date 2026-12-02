-- v198: the privacy policy's "is anything of the forum mirror still on Discord" check (task 113; web
-- app/lib/forumMirror/mirror.ts FORUM_MIRROR_LIVE_SQL, read on every visit to the public legal page
-- while the mirror is off): two partial indexes, so a "no" reads neither table whole, and one mark on
-- posts removed before the check could tell a removal in part from a whole one (task 113a).
--
-- forum_mirror_items_on_discord_idx — a copy the site published that is still there, or a post's copy
-- removed only in part (content {"left": true}: Discord kept its title and others' replies).
-- forum_mirror_jobs_may_have_landed_idx — the site's sends and removals whose outcome on Discord the
-- site does not know (mirror.ts UNANSWERED, word for word): an answer lost or never come, or tried and
-- waiting or stopped since. Finished jobs, sends that never reached Discord, reactions and edits are
-- left out, so the index holds only what the check reads.
--
-- The mark: until task 113 every removed post's row was emptied the same way (content NULL), whether
-- the whole post went or only its first message, so an old removal in part read as "nothing on
-- Discord". Every site post removed before the mark existed is marked once: an old WHOLE removal is
-- counted too, which only gives the fuller sentence ("copies may remain"), the same rule the page
-- uses when its read fails. Idempotent: a marked row no longer matches (content IS NULL). Words-free.
-- Apply it AFTER the web of task 113a is deployed: an older web empties a removal in part again
-- without the mark (a removal made by the newer web before v198 runs may be counted whole: the
-- accepted direction). The web works without it, only slower.
--
-- Locks, taken first and in the order an account deletion takes them (web app/lib/accountDeletion.ts
-- writes the jobs, then the items; the mirror's record of a copy does the same, mirror.ts record()),
-- so the two can never wait on each other: SHARE ROW EXCLUSIVE on site.forum_mirror_jobs, then on
-- site.forum_mirror_items. It covers what each statement below needs (SHARE for an index build, ROW
-- EXCLUSIVE for the UPDATE) and is held until COMMIT: writes to either table wait for the whole
-- file (reads go on), seconds on tables this size. Plain CREATE INDEX (not CONCURRENTLY:
-- install/migrate.sh applies a migration in one transaction).

BEGIN;

LOCK TABLE site.forum_mirror_jobs IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE site.forum_mirror_items IN SHARE ROW EXCLUSIVE MODE;

CREATE INDEX IF NOT EXISTS forum_mirror_items_on_discord_idx ON site.forum_mirror_items (id)
  WHERE origin = 'site' AND (removed_at IS NULL OR content ? 'left');

CREATE INDEX IF NOT EXISTS forum_mirror_jobs_may_have_landed_idx ON site.forum_mirror_jobs (id)
  WHERE direction = 'out' AND op IN ('post', 'comment', 'delete')
    AND state <> 'done' AND state <> 'refused' AND (state IN ('unsure', 'failed') OR tries > 0);

UPDATE site.forum_mirror_items SET content = '{"left": true}'::jsonb
 WHERE kind = 'post' AND origin = 'site' AND removed_at IS NOT NULL AND content IS NULL;

INSERT INTO public.schema_migrations (version, note)
VALUES (198, 'forum mirror: partial indexes for the privacy policy''s copies-on-Discord check; old removed posts marked as possibly partial')
ON CONFLICT DO NOTHING;

COMMIT;
