// A ban, timeout, unban or removal made ON a platform (task 112), as the site knows it: stream-api
// records what Twitch, Kick or YouTube reported (site.platform_mod_events, and its Mod history row in
// site.mod_log, action platform_<kind>) once it has matched and dropped the echo of the site's own
// fan-out (stream-api/chat-mod.js). This file is what moderators do with it. SERVER ONLY;
// dependency-free so `node --test` runs it against a real Postgres (the routes hand it the query).
//
//   • An OFFER: a ban (or YouTube's by-author removal) made there is shown to moderators in the hold
//     bar with Ban everywhere and Dismiss. A platform's own ban is never the site's by itself
//     (platforms ban for their own reasons: their filters, a mistaken click, another channel's
//     rules); the owner's "a ban should be everywhere" (decision 0023) is for a ban made HERE. It
//     waits until a moderator answers, the site acts on the person (any site ban, timeout or unban
//     after it), or the platform lifts it, or 7 days have passed (Mod history keeps it). Never
//     offered: the owner, Staff or a moderator here (the ceiling, read through both link tables),
//     nor a person banned here already (so nothing a moderator could not clear). A timeout or an
//     unban there offers nothing.
//   • What each platform REPORTED, shown on the user card before a moderator presses anything
//     (platformStates). It is never used to skip a platform's call: the site cannot know that a ban
//     made there still stands (Twitch's chat sends no unban at all; an unban made while the ingest
//     was down, or by another tool, is never heard), so a site ban always goes out and the platform's
//     own answer decides — Twitch's "already banned" reads "already banned there", a success.
import { CANONICAL_STANDING } from "./canonicalStanding.generated.mjs";
import { ACCOUNT_CANONICALS_SQL, canonicalsAccountsSql } from "./canonicalIdentity.ts";

type Query = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** One person's open offer: every platform that banned them there and nobody here has answered. */
export type PlatformOffer = {
  canonicalId: string;
  /** Their site account, when the platform identity is linked to one (the card opens on it). */
  matrixId: string | null;
  name: string;
  /** Every live site account the identity is linked to (both link tables), oldest id first: Ban
   *  everywhere reaches each, and two or more are named on the offer. */
  accounts: { id: string; name: string }[];
  /** Each platform, oldest first, with what it was ('ban', or YouTube's 'removed'). */
  platforms: { platform: string; kind: "ban" | "removed"; byName: string | null }[];
  /** The newest of them. */
  at: string;
};

/** The canonical's site accounts, read from BOTH link tables the way the ceiling reads them
 *  (canonicalIdentity.ts canonicalsAccountsSql): a subquery of matrix ids. */
const LINKED = (c: string) => `(SELECT la.m FROM ${canonicalsAccountsSql(`ARRAY[${c}]`)} la)`;

/** How long an offer nobody answered stays on the hold bar (Mod history keeps the row). No stream
 *  lasts this long, so an offer never leaves during the stream it happened in. */
const OFFER_DAYS = 7;

/** The site acted on the person after the platform's event, by TIME (the event's own row is written
 *  20 s after it arrives, so a site action in between has the lower id), on the identity or on a site
 *  account linked to it; or the platform lifted it since. Both are final (written once, never
 *  removed), so the event is stamped answered and never re-checked: lookups by target and time
 *  (site.mod_log's (target_id, created_at) index), never one `OR` over every later row. */
const ANSWERED = (e: string) => `(
       EXISTS (SELECT 1 FROM site.mod_log m
                WHERE m.target_id = ${e}.canonical_id AND m.created_at > ${e}.created_at AND m.action IN ('ban', 'timeout', 'unban'))
    OR EXISTS (SELECT 1 FROM ${LINKED(`${e}.canonical_id`)} acct (m) JOIN site.mod_log m ON m.target_id = acct.m
                WHERE m.created_at > ${e}.created_at AND m.action IN ('ban', 'timeout', 'unban'))
    OR EXISTS (SELECT 1 FROM site.platform_mod_events l
                WHERE l.platform = ${e}.platform AND l.platform_user_id = ${e}.platform_user_id
                  AND l.kind = 'unban' AND l.id > ${e}.id))`;

/** Stamp what has been answered since the last poll, and what has waited OFFER_DAYS: only events
 *  still open are looked at (the partial index), so a year of answered events costs nothing. Writes
 *  nothing when nothing changed. */
const STAMP_ANSWERED_SQL = `
  UPDATE site.platform_mod_events e SET answered_at = now()
   WHERE e.dismissed_at IS NULL AND e.answered_at IS NULL AND e.kind IN ('ban', 'removed')
     AND (e.created_at < now() - interval '${OFFER_DAYS} days' OR ${ANSWERED("e")})`;

/** The open offers, newest person first (at most 20 people), and how many people are open in all.
 *  The ceiling and "banned here" are asked on every poll (they can change back); what is final was
 *  stamped by STAMP_ANSWERED_SQL. */
const OPEN_OFFERS_SQL = `
  WITH open AS (
    SELECT e.* FROM site.platform_mod_events e
     WHERE e.dismissed_at IS NULL AND e.answered_at IS NULL AND e.kind IN ('ban', 'removed')
       -- the ceiling: the owner, Staff or a moderator here is never offered up for a ban
       AND NOT EXISTS (SELECT 1 FROM site.users u WHERE u.matrix_id IN ${LINKED("e.canonical_id")}
                        AND (u.is_admin OR u.is_staff OR u.is_mod))
       -- answered since the stamp a moment ago
       AND NOT ${ANSWERED("e")}
       -- banned here already (a permanent site ban of a linked account, or the identity's own)
       AND NOT EXISTS (SELECT 1 FROM site.bans b WHERE b.matrix_id IN ${LINKED("e.canonical_id")} AND b.expires_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM (${CANONICAL_STANDING}) s WHERE s.target_id = e.canonical_id AND s.action = 'ban')
  ), people AS (
    SELECT o.canonical_id,
           (array_agg(o.username ORDER BY o.id DESC))[1] AS last_username,
           json_agg(json_build_object('platform', o.platform, 'kind', o.kind, 'byName', o.by_name) ORDER BY o.id) AS platforms,
           max(o.created_at) AS at, max(o.id) AS newest, count(*) OVER () AS total
      FROM open o
     GROUP BY o.canonical_id
     ORDER BY newest DESC
     LIMIT 20
  )
  SELECT p.canonical_id, p.platforms, p.at, p.total,
         COALESCE((SELECT json_agg(json_build_object('id', u.matrix_id, 'name', COALESCE(NULLIF(u.display_name, ''), u.matrix_id)) ORDER BY u.matrix_id)
                     FROM site.users u WHERE u.matrix_id IN ${LINKED("p.canonical_id")} AND u.deleted_at IS NULL), '[]'::json) AS accounts,
         COALESCE(NULLIF((SELECT su.name FROM stream.users su WHERE su.id = p.canonical_id), ''), p.last_username, p.canonical_id) AS chat_name
    FROM people p
   ORDER BY p.newest DESC`;

export type OpenOffers = { offers: PlatformOffer[]; total: number };

/** The open offers. The ceiling is decided for the whole list in OPEN_OFFERS_SQL, before its 20: it
 *  leaves out anyone linked to the owner, Staff or a moderator, for EVERY caller. That equals the
 *  Dismiss route's ceiling for a plain moderator (the strictest caller), so every offer shown can be
 *  dismissed, and the count is of those. The ban route checks more: every identity of each account
 *  the ban reaches, so a person whose account also shares a SECOND identity with a moderator can be
 *  offered and then refused on Ban everywhere (as before this list was set-based; rare). The owner
 *  and Staff are never shown an offer about a moderator either, by design: a platform's ban of
 *  someone above the ceiling is never put up for a site ban. Two queries, however many are open. */
export async function openOffers(query: Query): Promise<OpenOffers> {
  await query(STAMP_ANSWERED_SQL, []);
  const { rows } = await query(OPEN_OFFERS_SQL, []);
  const total = Number(rows[0]?.total ?? 0);
  const offers: PlatformOffer[] = [];
  for (const r of rows) {
    const canonicalId = String(r.canonical_id);
    // One line per platform: the newest of that platform's open events.
    const seen = new Map<string, PlatformOffer["platforms"][number]>();
    for (const p of (r.platforms as PlatformOffer["platforms"]) ?? []) seen.set(p.platform, p);
    const accounts = ((r.accounts as { id: string; name: string }[]) ?? []).map((a) => ({ id: String(a.id), name: String(a.name) }));
    offers.push({
      canonicalId,
      matrixId: accounts[0]?.id ?? null,
      name: accounts[0]?.name ?? String(r.chat_name),
      accounts,
      platforms: [...seen.values()],
      at: new Date(r.at as string).toISOString(),
    });
  }
  return { offers, total: Math.max(total, offers.length) };
}

/** Dismiss every open offer about one person: the rows are marked and ONE Mod history row says who
 *  dismissed which (platform_ban_dismissed). Answers how many were open (0: nothing to dismiss —
 *  answered already, or never offered). */
const DISMISS_SQL = `
  WITH d AS (
    UPDATE site.platform_mod_events SET dismissed_by = $2, dismissed_at = now()
     WHERE canonical_id = $1 AND dismissed_at IS NULL AND answered_at IS NULL AND kind IN ('ban', 'removed')
    RETURNING id, platform
  )
  INSERT INTO site.mod_log (action, target_id, performed_by, reason)
  SELECT 'platform_ban_dismissed', $1, $2, string_agg(d.platform || ' #' || d.id, ', ' ORDER BY d.id)
    FROM d HAVING count(*) > 0
  RETURNING (SELECT count(*) FROM d)::int AS n`;

export async function dismissOffers(query: Query, canonicalId: string, mod: string): Promise<number> {
  const { rows } = await query(DISMISS_SQL, [canonicalId, mod]);
  return Number(rows[0]?.n ?? 0);
}

/** What each platform last reported about a person — a site account (every identity linked to it)
 *  or a chatter's canonical id — for the user card: the newest event per platform, unless it was
 *  lifted (an unban there, or a timeout that has ended). Mod-only (the card's route is requireMod). */
export type PlatformState = { platform: string; kind: "ban" | "timeout" | "removed"; at: string; until: string | null; byName: string | null };

const STATES_SQL = `
  WITH canon AS (
    SELECT canonical AS c FROM ${ACCOUNT_CANONICALS_SQL}
    UNION SELECT id FROM stream.users WHERE id = $1
  ), newest AS (
    SELECT DISTINCT ON (e.platform) e.platform, e.kind, e.created_at, e.expires_at, e.by_name, e.platform_user_id
      FROM site.platform_mod_events e JOIN canon ON canon.c = e.canonical_id
     ORDER BY e.platform, e.id DESC
  )
  -- A site unban that went through on that platform account since lifted it there (Twitch's chat
  -- sends no unban; Kick's unban of the site's own lift is its echo and is never recorded).
  SELECT n.platform, n.kind, n.created_at, n.expires_at, n.by_name FROM newest n
   WHERE NOT EXISTS (SELECT 1 FROM site.platform_mod_actions a
                      WHERE a.platform = n.platform AND a.target_platform_id = n.platform_user_id
                        AND a.action = 'unban' AND a.ok AND a.created_at > n.created_at)`;

export async function platformStates(query: Query, targetId: string, now = Date.now()): Promise<PlatformState[]> {
  const { rows } = await query(STATES_SQL, [targetId]);
  const out: PlatformState[] = [];
  for (const r of rows) {
    const kind = String(r.kind);
    const until = r.expires_at == null ? null : new Date(r.expires_at as string).toISOString();
    if (kind === "unban") continue;
    if (kind === "timeout" && (!until || Date.parse(until) <= now)) continue;
    out.push({ platform: String(r.platform), kind: kind as PlatformState["kind"], at: new Date(r.created_at as string).toISOString(), until, byName: r.by_name == null ? null : String(r.by_name) });
  }
  return out;
}
