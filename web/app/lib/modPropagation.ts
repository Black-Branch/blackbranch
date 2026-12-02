// Which platforms a ban, timeout or unban reached. The site action is stored first and the
// platform calls run after it in the background, each writing one row to
// site.platform_mod_actions under the action's batch id; this reads those rows back into ONE line
// — "Twitch ✓ · Kick ✗ (missing scope)" — for the mod who acted, the ✗ on Mod history and Bans
// rows, and a Retry that re-runs the failed ones (a retry joins the same batch; the newest row per
// platform is the answer).
//
// Relative imports only: node --test loads this with no "@/" alias.
import { platformLabel } from "./platforms.ts";

export type ActionRow = {
  id: number; platform: string; action: string; ok: boolean; status: number | null; detail: string | null;
  /** Whom the row is for: an action on two site accounts writes one row per account per platform. */
  targetId?: string | null;
};

/** Which of two answers says more is still to do (the worse one is shown for a platform). */
const SEVERITY: Record<Outcome["state"], number> = { failed: 6, uncertain: 5, waiting: 4, partial: 3, ok: 2, already: 1, skipped: 0 };

export type Outcome = {
  platform: string;
  /** done · already banned there (a success) · waiting for the next stream · not there · could not ·
   *  not certain (an unban whose ban may stand on YouTube under an id never learned: final). */
  state: "ok" | "already" | "waiting" | "failed" | "skipped" | "uncertain" | "partial";
  /** Why, in a few words; null when it worked. */
  reason: string | null;
  /** The row a Retry re-runs. */
  rowId: number;
  retryable: boolean;
};

const ORDER = ["twitch", "kick", "youtube"];
/** The most YouTube ban ids one unban press lifts (platformMod/youtube.ts). YouTube's quota table
 *  (developers.google.com/youtube/v3/determine_quota_cost, last updated 2026-11-12, read 2026-11-28)
 *  prices liveChatBans.delete at 200 units. A press lifts at most this many ids and makes at most one
 *  call more (the first lift the moderator's own link is refused 403 is repeated once with the
 *  broadcaster's permission, who then lifts the rest): six calls, 1,200 of the day's 10,000 units (the
 *  allowance the chat copies to YouTube spend too). An unban with more left says how many it lifted
 *  (five: the repeat lifts the same id), and its Retry lifts the next ones. A person usually has one
 *  id (one standing ban). */
export const YOUTUBE_MAX_LIFTS = 5;
const RETRYABLE = new Set(["ban", "timeout", "unban"]);

function reasonOf(r: ActionRow): string {
  if (r.detail === "no_capable_token") return "missing scope";
  if (r.detail === "needs_reconnect") return "needs reconnecting";
  // The streamer's only link there is another account than the configured channel's.
  if (r.detail === "link_not_channel") return "needs reconnecting as this channel";
  // The streamer's link there was made by signing in: "Allow sending" in Linked accounts.
  if (r.detail === "needs_posting_step") return "needs the posting step";
  if (r.detail === "not_live") return "not live";
  if (r.detail === "youtube_unreachable") return "YouTube could not be asked";
  // The purge's list was pruned (7 days) with messages still on it (platformMod/purgeWork.ts).
  if (r.detail === "list_expired") return "older than 7 days";
  if (r.detail === "no_ban_ref") return "no earlier ban there";
  if (r.detail === "waiting_interrupted") return "the send was interrupted";
  if (r.detail === "unban_more_left") return "more left";
  if (r.status === 401 || r.status === 403) return `refused, ${r.status}`;
  if (r.status != null) return `error ${r.status}`;
  return r.detail ? r.detail.slice(0, 40) : "failed";
}

/** Why a ban that waited for the next stream was not sent (platformMod/youtubeWaiting.ts). */
function cancelledWords(detail: string): string {
  const why = detail.split(":")[1] ?? "unban";
  if (why === "ban" || why === "timeout") return `replaced by a later ${why}`;
  if (why === "ended") return "ended before the stream";
  if (why === "ceiling") return "not allowed now";
  if (why === "unknown") return "no longer standing";
  return "lifted before the next stream";
}

/** The newest row per platform, as an outcome. A platform with no moderation API, or one this
 *  install has not set up, is left out: there was nothing to reach.
 *  @test-only used in this file (failedPlatforms, the status line); the test pins each case. */
export function outcomesOf(rows: ActionRow[]): Outcome[] {
  // A ban's purge writes into the ban's batch: on a platform with an action row, that row answers.
  const acted = new Set(rows.filter((r) => r.action !== "purge").map((r) => r.platform.toLowerCase()));
  // The newest row per platform AND per account it was for (a two-account action writes one each);
  // then, per platform, the worse of those answers (a newer "done" for one account never hides
  // "more left" for the other).
  const newest = new Map<string, ActionRow>();
  for (const r of rows) {
    const p = r.platform.toLowerCase();
    if (r.action === "purge" && acted.has(p)) continue;
    const key = `${p}\u0000${r.targetId ?? ""}`;
    const seen = newest.get(key);
    if (!seen || r.id > seen.id) newest.set(key, r);
  }
  const per = new Map<string, Outcome>();
  for (const [key, r] of newest) {
    const o = outcomeOf(key.split("\u0000")[0]!, r);
    if (!o) continue;
    const had = per.get(o.platform);
    if (!had || SEVERITY[o.state] > SEVERITY[had.state] || (SEVERITY[o.state] === SEVERITY[had.state] && o.rowId > had.rowId)) per.set(o.platform, o);
  }
  const out = [...per.values()];
  const rank = (p: string) => (ORDER.indexOf(p) < 0 ? ORDER.length : ORDER.indexOf(p));
  return out.sort((a, b) => rank(a.platform) - rank(b.platform) || a.platform.localeCompare(b.platform));
}

/** One row's answer, or null when the platform is not reachable from this install at all. */
function outcomeOf(platform: string, r: ActionRow): Outcome | null {
  if (r.detail === "unsupported" || /_unset$/.test(r.detail ?? "")) return null;
  // A purge's own row (a purge by itself): what it removed there, in words (task 112).
  const removed = r.action === "purge" ? purgeOutcome(platform, r) : null;
  if (removed) return removed;
  if (r.detail === "waiting_unban_uncertain") return { platform, state: "uncertain", reason: null, rowId: r.id, retryable: false };
  if (r.detail === "already_banned") return { platform, state: "already", reason: null, rowId: r.id, retryable: false };
  if (r.detail?.startsWith("waiting_cancelled")) return { platform, state: "skipped", reason: cancelledWords(r.detail), rowId: r.id, retryable: false };
  if (r.ok) return { platform, state: "ok", reason: null, rowId: r.id, retryable: false };
  if (r.detail === "waiting_for_stream") return { platform, state: "waiting", reason: null, rowId: r.id, retryable: false };
  // The sweep is sending a waiting ban (platformMod/youtubeWaiting.ts), or an unban waits for it.
  if (r.detail === "waiting_sending") return { platform, state: "waiting", reason: "being sent", rowId: r.id, retryable: false };
  if (r.detail === "waiting_send_out") return { platform, state: "waiting", reason: "lifted once the ban lands", rowId: r.id, retryable: false };
  if (/^target_no_/.test(r.detail ?? "")) return { platform, state: "skipped", reason: `not on ${platformLabel(platform)}`, rowId: r.id, retryable: false };
  return { platform, state: "failed", reason: reasonOf(r), rowId: r.id, retryable: RETRYABLE.has(r.action) };
}

/** Reader-captured YouTube lines carry ids the Data API cannot delete. */
const CANT_REMOVE = "can't remove their earlier messages from here";

/** "deleted 25/61 more_left" (or the older "deleted 25/25 (capped_25)"): how far a purge got. */
function purgeCount(detail: string | null): { removed: number; total: number; more: boolean; spent: boolean; stuck: number; held: number } | null {
  const m = /^deleted (\d+)\/(\d+)((?: [a-z_0-9]+)*)/.exec(detail ?? "");
  if (!m) return null;
  const flags = (m[3] ?? "").trim().split(" ");
  const n = (prefix: string) => Number(new RegExp(`^${prefix}_(\\d+)$`).exec(flags.find((f) => f.startsWith(`${prefix}_`)) ?? "")?.[1] ?? 0);
  return { removed: Number(m[1]), total: Number(m[2]), more: flags.includes("more_left"), spent: flags.includes("allowance_spent"), stuck: n("stuck"), held: n("held") };
}

/** A purge row's count in words: "61 removed", "25 of 61 removed", with the day's share said when it
 *  stopped the purge, and the messages the platform would not remove after every try. */
function countWords(c: { removed: number; total: number; spent: boolean; stuck: number; held: number }): string {
  const n = c.removed === c.total ? `${c.removed} removed` : `${c.removed} of ${c.total} removed`;
  if (c.spent) return `${n} (today's YouTube allowance for removals is used up)`;
  if (c.held > 0) return `${n} (${c.held} still with an earlier press)`;
  return c.stuck > 0 ? `${n} (${c.stuck} could not be removed)` : n;
}

/** A purge row as an outcome, or null to read it like any other row (a failure: could not, and why). */
function purgeOutcome(platform: string, r: ActionRow): Outcome | null {
  const d = r.detail ?? "";
  if (d === "no_messages") return { platform, state: "skipped", reason: "nothing to remove", rowId: r.id, retryable: false };
  if (d.startsWith("no_api_message_ids")) return { platform, state: "skipped", reason: CANT_REMOVE, rowId: r.id, retryable: false };
  const c = purgeCount(d);
  if (c) return { platform, state: c.removed === c.total ? "ok" : "partial", reason: countWords(c), rowId: r.id, retryable: false };
  return null;
}

/** The platforms where a purge left messages and may carry on (Remove the rest): its newest purge row
 *  there says more are left and the day's share is not spent, or that YouTube could not be asked (the
 *  list is kept: platformMod/youtube.ts purgeOnYouTube). */
export function restOf(rows: ActionRow[]): string[] {
  // The newest purge row per platform that is not a refusal of the moderator's permission: a press
  // refused after the list was made keeps the list, so the press before it still answers (the link
  // fixed, Remove the rest goes on); a first press refused keeps no list and has no row before it.
  const newest = new Map<string, ActionRow>();
  for (const r of rows) {
    if (r.action !== "purge" || TOKEN_REFUSALS.has(r.detail ?? "")) continue;
    const p = r.platform.toLowerCase();
    const seen = newest.get(p);
    if (!seen || r.id > seen.id) newest.set(p, r);
  }
  // More left, or held by an earlier press: Remove the rest stays (a press while still held says so
  // again; once the hold lapses it removes them), so held ids are never stranded.
  return [...newest].filter(([, r]) => { const c = purgeCount(r.detail); return r.detail === "youtube_unreachable" || (!!c && (c.more || c.held > 0)); }).map(([p]) => p)
    .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}
/** A press refused for the moderator's own permission (platformMod/tokenPick.ts Refused). */
const TOKEN_REFUSALS = new Set(["no_capable_token", "needs_reconnect", "link_not_channel", "needs_posting_step"]);

/** One platform's answer in words: "done", "already banned there", "waiting for the next stream",
 *  "not on YouTube", "could not (missing scope)", "5 lifted, more left", "25 of 61 removed". */
function outcomeWords(o: Outcome): string {
  if (o.state === "partial" || (o.state === "ok" && o.reason)) return o.reason ?? "done";
  if (o.state === "failed" && o.reason === "more left") return `${YOUTUBE_MAX_LIFTS} lifted, more left`;
  if (o.state === "ok") return "done";
  if (o.state === "already") return "already banned there";
  if (o.state === "waiting") return o.reason ?? "waiting for the next stream";
  if (o.state === "skipped") return o.reason ?? "not there";
  if (o.state === "uncertain") return "not certain: check Hidden users in YouTube Studio";
  return `could not (${o.reason})`;
}

/** "Twitch: done · Kick: could not (missing scope) · YouTube: not on YouTube". Empty when nothing
 *  was reached. */
export function propagationLine(outcomes: Outcome[]): string {
  return outcomes.map((o) => `${platformLabel(o.platform)}: ${outcomeWords(o)}`).join(" · ");
}

/** A purge row's answer, in a few words; null when there was nothing of theirs there. */
function removedOn(r: ActionRow): string | null {
  const name = platformLabel(r.platform);
  const d = r.detail ?? "";
  if (d === "no_messages" || d === "unsupported" || /_unset$/.test(d)) return null;
  // Reader-captured YouTube lines carry ids the Data API cannot delete (liveChatMessages.delete
  // takes only its own "LCC." ids); a liveChatBans ban stops new messages and removes none.
  if (d.startsWith("no_api_message_ids")) return `${name} ${CANT_REMOVE}`;
  const c = purgeCount(d);
  if (c) return `${name} ${countWords(c)}`;
  return r.ok ? null : `${name} not removed (${reasonOf(r)})`;
}

/**
 * What a ban's purge removed, one part per place: "Messages: 5 removed here · Twitch clears them
 * with the ban · Kick 2 removed · YouTube can't remove their earlier messages from here". Twitch
 * has no purge row with a ban (modPurge.ts runPurge): a Twitch ban or timeout clears the person's
 * chat there, so it is named when the ban landed. null when the ban purged nothing (switch off).
 * @test-only the status line below (fill) calls it; the test pins each place's words.
 */
export function removalLine(
  rows: ActionRow[], purged: number | null | undefined, opts: { clickedSkipped?: boolean; purgeFailed?: boolean } = {},
): string | null {
  if (opts.purgeFailed) return "Messages: couldn't be removed. Purge them by hand.";
  if (purged == null) return null;
  const parts = [purged > 0 ? `${purged} removed here` : "none to remove here"];
  if (opts.clickedSkipped) parts.push("the clicked message could not be removed");
  const newest = new Map<string, ActionRow>();
  for (const r of rows) {
    const key = `${r.action === "purge" ? "purge" : "act"}:${r.platform.toLowerCase()}`;
    const seen = newest.get(key);
    if (!seen || r.id > seen.id) newest.set(key, r);
  }
  const twitch = newest.get("act:twitch");
  if (twitch?.ok && !newest.has("purge:twitch")) parts.push(`Twitch clears them with the ${twitch.action === "timeout" ? "timeout" : "ban"}`);
  for (const p of ORDER) {
    const r = newest.get(`purge:${p}`);
    const said = r ? removedOn(r) : null;
    if (said) parts.push(said);
  }
  return `Messages: ${parts.join(" · ")}`;
}

/** The platforms an action FAILED on (✗) — what a history or Bans row marks. */
export function failedPlatforms(rows: ActionRow[]): string[] {
  return outcomesOf(rows).filter((o) => o.state === "failed").map((o) => o.platform);
}

type RowQuery = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** For each batch id, the platforms its action failed on. Server side (the log and bans routes). */
export async function failedByBatch(q: RowQuery, batchIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = [...new Set(batchIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const { rows } = await q(
    `SELECT id, batch_id::text AS batch_id, platform, action, ok, status, detail, target_id
       FROM site.platform_mod_actions WHERE batch_id = ANY($1::uuid[])`,
    [ids],
  );
  const by = new Map<string, ActionRow[]>();
  for (const r of rows) {
    const key = String(r.batch_id);
    const list = by.get(key) ?? [];
    list.push({ id: Number(r.id), platform: String(r.platform), action: String(r.action), ok: !!r.ok,
      status: r.status == null ? null : Number(r.status), detail: r.detail == null ? null : String(r.detail),
      targetId: r.target_id == null ? null : String(r.target_id) });
    by.set(key, list);
  }
  for (const [k, list] of by) {
    const failed = failedPlatforms(list);
    if (failed.length) out.set(k, failed);
  }
  return out;
}

// ─── Reading an action's outcome back, in the browser ────────────────────────

/** What the ban route answers about the fan-out it started; `purged` = the site lines its purge
 *  removed (null or absent: no purge). */
export type FanOut = { batchId?: string; platforms?: string[]; purged?: number | null; clickedSkipped?: boolean; purgeFailed?: boolean };

/** The platforms a ban's purge writes a row for (Twitch is left to the ban — modPurge.ts runPurge). */
const PURGE_ROW_PLATFORMS = ["kick", "youtube"];

async function batchRows(batchId: string): Promise<ActionRow[] | null> {
  try {
    const res = await fetch(`/api/mod/platform-actions?batchId=${encodeURIComponent(batchId)}&limit=50`, { cache: "no-store" });
    if (!res.ok) return null;
    const d = (await res.json()) as { actions?: ActionRow[] };
    return Array.isArray(d.actions) ? d.actions : [];
  } catch {
    return null;
  }
}

/**
 * Poll the batch until every platform the route named has answered (and, with a purge, Kick's and
 * YouTube's removal), or `tries` run out (the platform calls are network calls of their own).
 * Resolves with the outcomes so far. The community member card reads a ban's answers through it.
 */
export async function awaitPropagation(fan: FanOut, opts: PollOpts = {}): Promise<Outcome[]> {
  return outcomesOf(await awaitRows(fan, opts));
}

type PollOpts = { tries?: number; everyMs?: number; sleep?: (ms: number) => Promise<void> };

async function awaitRows(fan: FanOut, opts: PollOpts = {}): Promise<ActionRow[]> {
  if (!fan.batchId) return [];
  const tries = opts.tries ?? 10;
  const every = opts.everyMs ?? 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => { unref(setTimeout(r, ms)); }));
  const want = new Set((fan.platforms ?? []).map((p) => p.toLowerCase()));
  // A purge by itself writes a Twitch row too (its 1-second timeout); a ban's purge leaves Twitch to the ban.
  const wantPurge = fan.purged == null ? [] : want.size === 0 ? ["twitch", ...PURGE_ROW_PLATFORMS] : PURGE_ROW_PLATFORMS;
  let rows: ActionRow[] = [];
  for (let i = 0; i < tries; i++) {
    if (i > 0) await sleep(every);
    rows = (await batchRows(fan.batchId)) ?? rows;
    const have = new Set(rows.filter((r) => r.action !== "purge").map((r) => r.platform.toLowerCase()));
    const purgedOn = new Set(rows.filter((r) => r.action === "purge").map((r) => r.platform.toLowerCase()));
    if ((want.size > 0 || wantPurge.length > 0) && [...want].every((p) => have.has(p)) && wantPurge.every((p) => purgedOn.has(p))) break;
  }
  return rows;
}

/** Re-run every retryable failure; resolves once the retry route has answered for each.
 *  @test-only retryLine below calls it; the test pins which rows it re-runs. */
export async function retryFailed(outcomes: Outcome[]): Promise<void> {
  for (const o of outcomes) {
    if (o.state !== "failed" || !o.retryable) continue;
    await fetch("/api/mod/platform-actions/retry", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: o.rowId }),
    }).catch(() => null);
  }
}

// ─── One status line per action, for the toast ───────────────────────────────

/** A person a typed name matched, as the server names them (modTargetName.ts). */
export type LineChoice = { id: string; label: string; accountIds?: string[] };

export type StatusLine = {
  id: number; label: string; outcomes: Outcome[] | null; fan: FanOut;
  /** What the ban's purge removed (removalLine); null without a purge, until read, and for a purge
   *  by itself (its platforms' words already say it). */
  removal: string | null;
  /** The platforms where the purge left messages it can still remove (Remove the rest). */
  rest?: readonly string[];
  /** Why its Undo did not go through: said under it, the platforms' results and Retry kept. */
  note?: string;
  /** A typed command that met several people: one button each; a press carries it out for them. */
  choices?: readonly LineChoice[];
  pick?: (c: LineChoice) => void;
};

/** A timer that never holds a process open (node --test); a no-op in the browser. */
function unref<T>(t: T): T {
  (t as { unref?: () => void }).unref?.();
  return t;
}
// The result stays where the moderator can read it until they dismiss it or act again: one line,
// the newest action's (task 111 — it used to vanish after 15 seconds, before a busy moderator looked).
let lines: readonly StatusLine[] = [];
const subs = new Set<() => void>();
let nextId = 1;

function publish(next: readonly StatusLine[]) {
  lines = next;
  for (const fn of Array.from(subs)) fn();
}

async function fill(id: number, fan: FanOut, tries?: number) {
  const rows = await awaitRows(fan, { tries });
  const outcomes = outcomesOf(rows);
  // A purge by itself (no platform action of its own): each platform's words are its removal.
  const alone = (fan.platforms ?? []).length === 0;
  const removal = alone ? null : removalLine(rows, fan.purged, { clickedSkipped: fan.clickedSkipped === true, purgeFailed: fan.purgeFailed === true });
  publish(lines.map((l) => (l.id === id ? { ...l, outcomes, removal, rest: restOf(rows) } : l)));
}

/** Remove the rest: carry the line's purge on where it stopped (POST /api/mod/purge/continue, which
 *  answers once that platform's share is sent), then read the batch again. */
export async function continueLine(id: number): Promise<void> {
  const l = lines.find((x) => x.id === id);
  if (!l?.rest?.length || !l.fan.batchId) return;
  const batchId = l.fan.batchId;
  publish(lines.map((x) => (x.id === id ? { ...x, outcomes: null, rest: [] } : x)));
  let refused: string | null = null;
  for (const platform of l.rest) {
    const res = await fetch("/api/mod/purge/continue", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batchId, platform }),
    }).catch(() => null);
    if (!res) refused = "Remove the rest: the site could not be reached. Try again.";
    else if (!res.ok) refused = (await res.text().catch(() => "")).trim().slice(0, 200) || `Remove the rest: refused (${res.status}).`;
  }
  await fill(id, l.fan, 1);
  if (refused) noteLine(id, refused);
}

/** Show "<label> · Twitch: done · Kick: could not (…)" for an action the route just started; it
 *  replaces the line before it. Without a batch (nothing went to the platforms) the label stands alone. */
export function trackPropagation(label: string, fan: FanOut): number {
  const id = nextId++;
  publish([{ id, label, outcomes: fan.batchId ? null : [], fan, removal: null }]);
  if (fan.batchId) void fill(id, fan);
  return id;
}

/** The line's own words replaced (its Undo was pressed): the platforms it named no longer apply. */
export function relabelLine(id: number, label: string): void {
  publish(lines.map((l) => (l.id === id ? { ...l, label, outcomes: [], removal: null } : l)));
}

/** The line's Undo failed: said on the line, which keeps what the action itself did. */
export function noteLine(id: number, note: string): void {
  publish(lines.map((l) => (l.id === id ? { ...l, note } : l)));
}

/** A typed command met several people: `text` and one button per person in the box, in place of
 *  the line before; a press takes the box away and runs `pick` for that person. */
export function offerChoices(text: string, choices: readonly LineChoice[], pick: (c: LineChoice) => void): void {
  const id = nextId++;
  publish([{ id, label: text, outcomes: [], fan: {}, removal: null, choices,
    pick: (c) => { dismissLine(id); pick(c); } }]);
}

/** The ✕ on the line. */
export function dismissLine(id: number): void {
  publish(lines.filter((l) => l.id !== id));
}

/** The status line's Retry: re-run its failures, then read the batch again. */
export async function retryLine(id: number): Promise<void> {
  const l = lines.find((x) => x.id === id);
  if (!l?.outcomes) return;
  publish(lines.map((x) => (x.id === id ? { ...x, outcomes: null } : x)));
  // The retry route waits for each platform's answer, so one read sees the new rows.
  await retryFailed(l.outcomes);
  await fill(id, l.fan, 1);
}

export function statusLines(): readonly StatusLine[] {
  return lines;
}

export function subscribeStatusLines(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}
