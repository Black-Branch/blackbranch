// Admin Panel › Site › Discord › Forum, server side: what the page shows about the forum mirror and
// the one save that pairs it (which Discord forum, which site forum, the tag mapping, the switch).
// The route checks is_admin + same-origin first (app/api/admin/community/discord/forum/route.ts).
// SERVER ONLY; deps injected (mirrorServer.ts wires them).
import { janitorState, janitorWords } from "./janitorState.ts";
import { linkedGuildOf, type BridgeLinks } from "../community/discordLinks.ts";
import { cleanTagMap, type TagPair } from "./mirrorText.ts";
import { ADMIN_REMOVAL_REASONS, REASONS, pairable, relayKeepsItsWait, type ForumChannel, type MirrorTransport, type Query, type RelayFeature } from "./mirror.ts";

export type MirrorAdminDeps = {
  query: Query;
  /** The bridge's relay through its door; null when no door is set up (the bundle, or not yet). */
  transport: MirrorTransport | null;
  links: () => Promise<BridgeLinks | null>;
  hubRoomId: () => Promise<string | null>;
  repair: (by: string) => Promise<void>;
  /** The moderation log (modlog.ts appendModLog): an admin's "removed by hand" is written there. */
  modLog: (e: { action: "forum_mirror_removed_by_hand"; target: string; by: string; reason: string }) => Promise<void>;
  log?: Pick<Console, "log">;
};

/** One removal an admin must handle: its true cause, the Discord post it is in (a link built from
 *  Discord's ids — never words), and when it was sent; `id` is what "removed by hand" names. */
export type MirrorRemoval = { id: number; reason: string; link: string | null; sentAt: string | null };

export type MirrorProblem = { at: string; side: "to Discord" | "to the site"; what: string; title: string | null; reason: string };
export type MirrorView = {
  /** The site reaches a bridge on another machine through its door (the relay lives behind it). */
  available: boolean;
  enabled: boolean;
  guildId: string | null;
  channelId: string | null;
  roomRowId: number | null;
  tagMap: TagPair[];
  pairedAt: string | null;
  /** A moderator's pause (Mod Panel, beside the lockdown): nothing crosses until resumed. */
  pausedAt: string | null;
  forums: { id: number; name: string; ok: boolean; why: string | null }[];
  /** The linked Discord server's forum channels the bot can see; null when they could not be read. */
  channels: ForumChannel[] | null;
  relay: { state: string; words: string } | null;
  /** What the bridge carries (task 78): an older bridge says none (words only); its file limits; the
   *  state of the bridge's emoji table ("ok", "unread", or why the mirror writes nothing to it). null:
   *  no door, or the bridge did not answer. */
  carries: { features: RelayFeature[]; fileMax: number | null; filesMax: number | null; emojiTable: string | null } | null;
  /** The bridge answered but does not state the wait the deletion's check counts on (an older bridge,
   *  mirror.ts relayKeepsItsWait): a copy it finds is not removed until it is updated. */
  bridgeUpdate: boolean;
  /** The bridge's media janitor in one sentence (janitorState.ts), or null when the bridge did not answer. */
  janitor: { warn: boolean; text: string } | null;
  /** Reactions not mirrored in the last day (counted apart, so they never push a post off `problems`). */
  reactionsStopped: number;
  /** Files from Discord (task 78, M2/M3): copied at all, the hour's budgets in MB (in total, from one
   *  Discord author), and the copied files whose removal from the homeserver still waits, with why. */
  files: { carry: boolean; hourMb: number; authorHourMb: number; removalsWaiting: number; removalNotes: string[];
    /** Files the mirror will not delete because the three facts did not agree (at most 50): each with why. */
    byHand: { mxc: string; reason: string }[] };
  lastToDiscord: string | null;
  lastToSite: string | null;
  waiting: number;
  /** Removals of a deleted account's copies on Discord still waiting (the mirror off, or the bridge down). */
  removalsWaiting: number;
  /** Of those, the ones that need an admin (Discord refused; the bridge lost its record). */
  removalsRefused: number;
  /** What those need, in the mirror's fixed sentences. */
  removalNotes: string[];
  /** Each of those, oldest first (at most 50): its cause and the post. */
  removals: MirrorRemoval[];
  problems: MirrorProblem[];
};

const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const SNOW = /^\d{17,20}$/;
const PROBLEM_STATES = ["filtered", "banned", "limited", "refused", "failed", "unsure"];
const WHAT: Record<string, string> = { post: "a post", comment: "a comment", edit: "an edit", delete: "a removal", retitle: "a new title", react: "a reaction", unreact: "a reaction's removal" };

const MB = 1024 * 1024;
/** The most an owner may set the hour's budget for files from Discord to (MB). */
const FILES_HOUR_MB_MAX = 100_000;
const isoOrNull = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

async function guildOf(d: MirrorAdminDeps): Promise<{ guild: string | null; links: BridgeLinks | null }> {
  const links = await d.links().catch(() => null);
  return { guild: links ? linkedGuildOf(links, await d.hubRoomId())?.guildId ?? null : null, links };
}

export async function mirrorView(d: MirrorAdminDeps): Promise<MirrorView> {
  const m = (await d.query(`SELECT enabled, discord_guild_id, discord_channel_id, room_row_id, tag_map, paired_at, paused_at,
      carry_discord_files, discord_bytes_hour, discord_bytes_author_hour FROM site.forum_mirror WHERE id = 1`)).rows[0] ?? {};
  const forums = (await d.query(`SELECT id, name, kind, see_rule, post_rule, archived, encrypted, matrix_room_id FROM site.community_rooms WHERE kind = 'forum' AND NOT archived ORDER BY name, id`)).rows
    .map((r) => { const why = pairable(r); return { id: r.id as number, name: r.name as string, ok: !why, why }; });
  const stats = (await d.query(`SELECT
      (SELECT max(done_at) FROM site.forum_mirror_jobs WHERE direction = 'out' AND state = 'done' AND op IN ('post', 'comment')) AS last_out,
      (SELECT max(done_at) FROM site.forum_mirror_jobs WHERE direction = 'in' AND state = 'done' AND op IN ('post', 'comment')) AS last_in,
      (SELECT count(*)::int FROM site.forum_mirror_jobs WHERE state = 'waiting') AS waiting,
      (SELECT count(*)::int FROM site.forum_mirror_jobs WHERE state = 'waiting' AND payload ? 'erase') AS removals_waiting,
      (SELECT count(*)::int FROM site.forum_mirror_jobs WHERE state = 'waiting' AND payload ? 'erase' AND reason IS NOT NULL) AS removals_refused`)).rows[0] ?? {};
  const problems = (await d.query(`SELECT direction, op, state, reason, done_at, created_at
      FROM site.forum_mirror_jobs
     WHERE (state = ANY($1::text[]) OR (state = 'skipped' AND reason IS NOT NULL) OR (state = 'done' AND reason IS NOT NULL))
       AND op NOT IN ('react', 'unreact')
     ORDER BY id DESC LIMIT 10`, [PROBLEM_STATES])).rows.map((r) => ({
    at: isoOrNull(r.done_at ?? r.created_at)!, side: r.direction === "out" ? "to Discord" as const : "to the site" as const,
    // A finished job keeps no words (the rule: removed or stopped text is not kept), so no title here.
    what: WHAT[r.op as string] ?? "something", title: null, reason: (r.reason as string) ?? "",
  }));
  const relayStatus = d.transport ? await d.transport.status().catch(() => null) : null;
  const { guild } = d.transport ? await guildOf(d) : { guild: null };
  const channels = d.transport && guild ? await d.transport.channels(guild).catch(() => null) : null;
  return {
    available: !!d.transport,
    enabled: m.enabled === true, guildId: (m.discord_guild_id as string) ?? null, channelId: (m.discord_channel_id as string) ?? null,
    roomRowId: (m.room_row_id as number) ?? null, tagMap: cleanTagMap(m.tag_map), pairedAt: isoOrNull(m.paired_at), pausedAt: isoOrNull(m.paused_at),
    forums, channels,
    relay: d.transport ? (relayStatus ? relayStatus.gateway : { state: "unreachable", words: "The site cannot reach the bridge's door." }) : null,
    carries: relayStatus ? { features: relayStatus.features ?? [], fileMax: relayStatus.limits?.fileMax ?? null, filesMax: relayStatus.limits?.filesMax ?? null, emojiTable: relayStatus.emojiTable ?? null } : null,
    bridgeUpdate: !!relayStatus && !relayKeepsItsWait(relayStatus.limits),
    janitor: janitorWords(janitorState(!!relayStatus, relayStatus?.janitor, Date.now()), m.enabled === true),
    reactionsStopped: Number((await d.query(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs
        WHERE op IN ('react', 'unreact') AND done_at > now() - interval '1 day'
          AND (state = ANY($1::text[]) OR (state = 'skipped' AND reason IS NOT NULL))`, [PROBLEM_STATES])).rows[0]?.n ?? 0),
    lastToDiscord: isoOrNull(stats.last_out), lastToSite: isoOrNull(stats.last_in), waiting: Number(stats.waiting ?? 0),
    removalsWaiting: Number(stats.removals_waiting ?? 0), removalsRefused: Number(stats.removals_refused ?? 0),
    removalNotes: (await d.query(`SELECT DISTINCT reason FROM site.forum_mirror_jobs WHERE state = 'waiting' AND payload ? 'erase' AND reason IS NOT NULL ORDER BY reason`)).rows.map((r) => String(r.reason)),
    removals: await removalsForAdmin(d, (m.discord_guild_id as string) ?? null, (m.discord_channel_id as string) ?? null),
    files: {
      carry: m.carry_discord_files !== false, hourMb: Math.round(Number(m.discord_bytes_hour ?? 0) / MB), authorHourMb: Math.round(Number(m.discord_bytes_author_hour ?? 0) / MB),
      removalsWaiting: Number((await d.query(`SELECT count(*)::int AS n FROM site.forum_mirror_media WHERE state = 'purge'`)).rows[0]?.n ?? 0),
      removalNotes: (await d.query(`SELECT DISTINCT reason FROM site.forum_mirror_media WHERE state = 'purge' AND reason IS NOT NULL ORDER BY reason`)).rows.map((r) => String(r.reason)),
      byHand: (await d.query(`SELECT mxc, reason FROM site.forum_mirror_media WHERE state = 'byhand' ORDER BY created_at, mxc LIMIT 50`)).rows.map((r) => ({ mxc: String(r.mxc), reason: String(r.reason ?? "") })),
    },
    problems,
  };
}

/** The account deletion's removals only an admin can end, each with the Discord post it is in: the
 *  copy itself when the site recorded it; for a send whose answer was lost, the post a comment went
 *  under, or (a lost post) the forum. Ids only, from the mirror's own records. */
const REMOVALS_SQL = `SELECT e.id, e.reason, e.payload->>'unsureKey' AS unsure_key,
         i.discord_thread_id AS thread, i.discord_message_id AS message, r.discord_thread_id AS root_thread,
         s.created_at AS sent_at
    FROM site.forum_mirror_jobs e
    LEFT JOIN site.forum_mirror_items i ON e.payload->>'unsureKey' IS NULL AND i.matrix_event_id = e.payload->>'redacts'
    LEFT JOIN site.forum_mirror_items r ON e.payload->>'unsureKey' IS NOT NULL AND r.kind = 'post' AND r.matrix_event_id = e.payload->>'root'
    LEFT JOIN site.forum_mirror_jobs s ON s.direction = 'out' AND s.source_key = COALESCE(e.payload->>'unsureKey', 'msg:' || (e.payload->>'redacts'))
   WHERE e.state = 'waiting' AND e.payload ? 'erase' AND e.reason = ANY($1::text[])`;

async function removalsForAdmin(d: Pick<MirrorAdminDeps, "query">, guild: string | null, channel: string | null, only?: number): Promise<MirrorRemoval[]> {
  const rows = (await d.query(`${REMOVALS_SQL}${only === undefined ? "" : " AND e.id = $2"} ORDER BY e.id LIMIT 50`,
    only === undefined ? [[...ADMIN_REMOVAL_REASONS]] : [[...ADMIN_REMOVAL_REASONS], only])).rows;
  const at = (...ids: unknown[]) => (guild && ids.every((x) => typeof x === "string" && SNOW.test(x)) ? `https://discord.com/channels/${guild}/${ids.join("/")}` : null);
  return rows.map((r) => ({
    id: Number(r.id), reason: String(r.reason),
    link: r.unsure_key ? (r.root_thread ? at(r.root_thread) : at(channel)) : at(r.thread, r.message),
    sentAt: isoOrNull(r.sent_at),
  }));
}

const refuse = (status: number, error: string) => reply({ error }, status);
const NOT_WAITING = "That removal is not waiting for an admin (it went, or it was already ticked off). Reload the page.";

/** POST …/discord/forum {removedByHand: id}: an admin removed that copy on Discord by hand (the
 *  bridge could not): that one removal ends, with a line in the moderation log. Only a removal the
 *  card lists as needing an admin can be ended this way. */
export async function removedByHandResponse(req: Request, d: MirrorAdminDeps, by: string): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = b?.removedByHand;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return refuse(400, "Say which removal.");
  const m = (await d.query(`SELECT discord_guild_id, discord_channel_id FROM site.forum_mirror WHERE id = 1`)).rows[0] ?? {};
  const [one] = await removalsForAdmin(d, (m.discord_guild_id as string) ?? null, (m.discord_channel_id as string) ?? null, id);
  if (!one) return refuse(404, NOT_WAITING);
  const ended = await d.query(`UPDATE site.forum_mirror_jobs SET state = 'done', reason = $2, done_at = now()
      WHERE id = $1 AND state = 'waiting' AND payload ? 'erase' AND reason = ANY($3::text[]) RETURNING payload->>'unsureKey' AS unsure_key`,
    [one.id, REASONS.removedByHand, [...ADMIN_REMOVAL_REASONS]]);
  if (!ended.rows.length) return refuse(404, NOT_WAITING);
  const unsureKey = (ended.rows[0]!.unsure_key as string | null) ?? null;
  // The relay drops the hash it kept to look for that lost send.
  if (unsureKey && d.transport) await d.transport.discord({ key: `out:${unsureKey}`, op: "forget" }).catch(() => null);
  await d.modLog({ action: "forum_mirror_removed_by_hand", target: "site", by, reason: one.link ?? `removal ${one.id}` });
  (d.log ?? console).log(`[community] ${by}: forum mirror removal ${one.id} marked removed by hand`);
  return reply({ ok: true, words: "Marked as removed by hand.", view: await mirrorView(d) });
}

/** POST …/discord/forum {enabled, channelId, roomRowId, tagMap}: the pairing and the switch. */
export async function saveMirrorResponse(req: Request, d: MirrorAdminDeps, by: string): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || typeof b !== "object" || Array.isArray(b)) return refuse(400, "Not a forum mirror setting.");
  if (typeof b.enabled !== "boolean") return refuse(400, "Say whether the mirror is on.");
  const channelId = b.channelId === null || b.channelId === "" || b.channelId === undefined ? null : b.channelId;
  if (channelId !== null && !(typeof channelId === "string" && SNOW.test(channelId))) return refuse(400, "A Discord channel ID is 17 to 20 digits.");
  const roomRowId = b.roomRowId === null || b.roomRowId === undefined ? null : b.roomRowId;
  if (roomRowId !== null && !Number.isInteger(roomRowId)) return refuse(400, "Pick a forum from the list.");
  if (!d.transport) return refuse(409, "The forum mirror needs the Discord bridge's door: set the bridge's address and key in Site › Discord › Bridge.");
  if (b.enabled && (!channelId || roomRowId === null)) return refuse(400, "Pick the Discord forum and the site's forum before switching the mirror on.");
  // Files from Discord (task 78, M2/M3): optional (a page without them leaves them as they are).
  const files = b.files as { carry?: unknown; hourMb?: unknown; authorHourMb?: unknown } | undefined;
  if (files !== undefined) {
    if (!files || typeof files !== "object" || typeof files.carry !== "boolean") return refuse(400, "Say whether files from Discord are copied.");
    const h = files.hourMb, a = files.authorHourMb;
    if (!Number.isInteger(h) || (h as number) < 0 || (h as number) > FILES_HOUR_MB_MAX) return refuse(400, `The hour's file allowance is a whole number of MB, 0 to ${FILES_HOUR_MB_MAX}.`);
    if (!Number.isInteger(a) || (a as number) < 0 || (a as number) > (h as number)) return refuse(400, "One Discord author's allowance is a whole number of MB, no more than the hour's.");
  }

  let guild: string | null = null;
  let tags: TagPair[] = [];
  if (channelId) {
    const g = await guildOf(d);
    if (!g.links) return refuse(409, "The site cannot read what the Discord bridge has linked right now. Try again in a minute.");
    if (!g.guild) return refuse(409, "Link the community to its Discord server first (step 3).");
    if (g.links.links.some((l) => l.channelId === channelId)) return refuse(409, "The bridge links that channel to a room. A mirrored forum must stay unlinked in the bridge: unlink it first.");
    if ((await d.query(`SELECT 1 FROM site.community_rooms WHERE discord_channel_id = $1`, [channelId])).rows.length) return refuse(409, "A room is marked for that channel in Links. Unlink it first.");
    const list = await d.transport.channels(g.guild).catch(() => null);
    if (!list) return refuse(503, "The bridge could not list the Discord server's forum channels right now. Try again in a minute.");
    const ch = list.find((c) => c.id === channelId);
    if (!ch) return refuse(409, "That is not a forum channel the bridge's bot can see in the linked Discord server.");
    const known = new Set(ch.tags.map((t) => t.id));
    tags = cleanTagMap(b.tagMap).filter((p) => known.has(p.discordTagId));
    guild = g.guild;
  }
  if (roomRowId !== null) {
    const r = (await d.query(`SELECT kind, see_rule, post_rule, archived, encrypted, matrix_room_id FROM site.community_rooms WHERE id = $1`, [roomRowId])).rows[0];
    if (!r) return refuse(404, "That forum is gone. Reload the page.");
    const why = pairable(r);
    if (why) return refuse(409, why);
  }
  const before = (await d.query(`SELECT enabled, discord_channel_id, room_row_id FROM site.forum_mirror WHERE id = 1`)).rows[0] ?? {};
  await d.query(`UPDATE site.forum_mirror SET enabled = $1, discord_guild_id = $2, discord_channel_id = $3, room_row_id = $4, tag_map = $5::jsonb, updated_at = now(), updated_by = $6 WHERE id = 1`,
    [b.enabled, guild, channelId, roomRowId, JSON.stringify(tags), by]);
  if (files !== undefined) {
    await d.query(`UPDATE site.forum_mirror SET carry_discord_files = $1, discord_bytes_hour = $2, discord_bytes_author_hour = $3 WHERE id = 1`,
      [files.carry, (files.hourMb as number) * MB, (files.authorHourMb as number) * MB]);
  }
  const moved = before.enabled !== b.enabled || before.discord_channel_id !== channelId || before.room_row_id !== roomRowId;
  if (moved) await d.repair(by);
  (d.log ?? console).log(`[community] ${by}: forum mirror ${b.enabled ? "on" : "off"} (channel ${channelId ?? "none"}, forum row ${roomRowId ?? "none"}, ${tags.length} tag pair(s))`);
  return reply({ ok: true, words: b.enabled ? (moved ? "The forum mirror is on. New posts on either side are mirrored from now on." : "Saved.") : "The forum mirror is off.", view: await mirrorView(d) });
}
