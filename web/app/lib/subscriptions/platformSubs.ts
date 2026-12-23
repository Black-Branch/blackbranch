// Subscriptions bought on Twitch, Kick and YouTube, counted through a linked account.
//
// A viewer who linked the account, and is subscribed there at a level the streamer's Counts as table
// (`money.countsAs`) maps to a site tier, holds that tier. One record per platform account
// (external_id = the platform's user id; provider_status = the level; tier = the table's answer),
// written through the one transition function, and only from what the platform itself said
// (state.ts rules (a)–(c), (e)):
//   • Twitch  — read with the broadcaster's own token (twitchSubs.ts), about linked ids only: daily,
//               when it is switched on, on a fresh event session, on a link, and for whoever an event
//               names. The events are hints: what is written is what the read after them said. Absent
//               from a complete answer = ended; a failed read ends nobody.
//   • Kick    — its signed webhook events (kickSubs.ts; app/api/billing/kick/webhook), to the end
//               they name. Kick has no list to read and tells of no end.
//   • YouTube — the member badge on a linked account's own chat lines, for 30 days after the last one.
//               The badge shows months and never the level: a member counts as the lowest-priced one.
//
// LINKED = a site.accounts oauth row (from the link on) or a site.platform_links row (from the first
// chat line on). Nobody is matched by name, and someone who is not linked is written nowhere.
//
// ONLY WHILE IT IS USED. A platform whose levels all count as Nothing is no source
// (entitlement.ts): it is asked nothing and nothing is written; its records stay as they were, and
// mapping a level again brings them back.
//
// Nothing here moves money or announces anything. Injectable factories, as patreon.ts: the tests drive
// them on a real database with fake platforms.
import type { Pool, PoolClient } from "pg";
import type { createConcurrencyGate } from "../concurrencyGate.ts";
import { PLATFORM_PROVIDERS, platformCounts, type PlatformLevels, type PlatformProvider } from "../countsAsLevels.ts";
import { DELETION_IN_PROGRESS } from "../deletionInProgress.generated.mjs";
import { isLockTimeout, lockTimeoutSql } from "../lockWait.ts";
import { GRACE_DAYS } from "./grace.ts";
import { subscriptionSources } from "./entitlement.ts";
import { subscribeKick, unsubscribeKick, type KickSubs } from "./kickSubs.ts";
import { platformLevelsNow } from "./platformSettings.ts";
import { releaseRecords, writeTransition, type TransitionResult } from "./state.ts";
import { readTwitchSubs, TWITCH_IDS_PER_READ, TWITCH_SUBS_SCOPE } from "./twitchSubs.ts";
import type { NormalStatus, Observation, Provider } from "./types.ts";

type Gate = ReturnType<typeof createConcurrencyGate>;
type Db = Pick<Pool, "query"> | PoolClient;
const DAY_MS = 86_400_000;
/** Past the end Kick named: a renewal's event may come a little late. */
const KICK_GRACE_DAYS = 3;
/** How long a member badge on a chat line counts. */
const YOUTUBE_DAYS = 30;

export type PlatformSubsDeps = {
  pool: Pool;
  levels: () => PlatformLevels;
  /** Twitch's answer for up to 100 linked ids, or null while the streamer's link lacks the scope. */
  twitch: () => Promise<((ids: readonly string[]) => Promise<Map<string, string>>) | null>;
  /** After a commit that changed what somebody holds: the badge, the tier cache, the badge map. */
  effects: (viewer: string, r: TransitionResult | null) => Promise<void>;
  budget: Gate;
  sources?: () => readonly Provider[];
  now?: () => Date;
  log?: Pick<Console, "log" | "warn" | "error">;
};

type Prior = { tier: string | null; status: NormalStatus; provider_status: string; renews: boolean; period_end: Date | null; access_until: Date | null; source_event_at: Date };

/** @test-only exported so platformSubs.test.ts drives it on a real database with fake platforms;
 *  the site's binding (bound(), below) is made from it. */
export function createPlatformSubs(deps: PlatformSubsDeps) {
  const now = () => deps.now?.() ?? new Date();
  const log = deps.log ?? console;
  const sources = () => deps.sources?.() ?? subscriptionSources();
  const counts = (p: PlatformProvider) => platformCounts(deps.levels(), p);

  /** The site account this platform account is linked to: never a deleted one (a banned person's
   *  links outlive their account), never one whose deletion is in progress. */
  async function linkedViewer(db: Db, p: PlatformProvider, userId: string): Promise<string | null> {
    const { rows } = await db.query<{ matrix_id: string }>(
      `SELECT l.matrix_id FROM (
         SELECT matrix_id FROM site.accounts WHERE provider = $1 AND provider_account_id = $2 AND type = 'oauth'
         UNION SELECT matrix_id FROM site.platform_links WHERE platform = $1 AND platform_id = $2) l
         JOIN site.users u ON u.matrix_id = l.matrix_id
        WHERE u.deleted_at IS NULL AND NOT (${DELETION_IN_PROGRESS.predicate("l.matrix_id")})`, [p, userId]);
    return rows.length === 1 ? rows[0]!.matrix_id : null;
  }
  async function linkedIds(p: PlatformProvider, among: readonly string[] | null): Promise<string[]> {
    const { rows } = await deps.pool.query<{ id: string }>(
      `SELECT id FROM (
         SELECT provider_account_id AS id FROM site.accounts WHERE provider = $1 AND type = 'oauth'
         UNION SELECT platform_id FROM site.platform_links WHERE platform = $1) l
        WHERE $2::text[] IS NULL OR id = ANY($2::text[]) ORDER BY id`, [p, among]);
    return rows.map((r) => r.id);
  }
  async function recordOf(db: Db, p: PlatformProvider, userId: string): Promise<Prior | null> {
    const { rows } = await db.query<Prior>(
      `SELECT tier, status, provider_status, renews, period_end, access_until, source_event_at
         FROM site.subscription_records WHERE provider = $1 AND external_id = $2`, [p, userId]);
    return rows[0] ?? null;
  }

  /** Write what a platform said of one account, for the viewer it is linked to. `state` is asked under
   *  the viewer's lock with the record as it stands; null from it = nothing to write. */
  async function observe(p: PlatformProvider, userId: string, via: "webhook" | "recheck" | "link",
    state: (prior: Prior | null) => Omit<Observation, "provider" | "externalId" | "accountRef"> | null): Promise<boolean> {
    const viewer = await linkedViewer(deps.pool, p, userId);
    if (!viewer) return false;
    const release = await deps.budget.acquire();
    if (!release) throw new Error("connection budget full");
    let client: PoolClient | null = null;
    let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
    let result: TransitionResult | null = null;
    try {
      client = await deps.pool.connect();
      await client.query("BEGIN");
      await client.query(lockTimeoutSql());
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${viewer}`]);
      // Under the viewer's lock (an unlink and a deletion take it too): still theirs, still here?
      const said = (await linkedViewer(client, p, userId)) === viewer ? state(await recordOf(client, p, userId)) : null;
      if (said) result = await writeTransition(client, { via, viewer, observations: [{ ...said, provider: p, externalId: userId, accountRef: userId }], sources: sources() });
      await client.query("COMMIT");
    } catch (e) {
      if (client) await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
      // A lock wait cut at the bound: the connection is destroyed, never returned (lockWait.ts).
      if (isLockTimeout(e)) rollbackErr ??= e as Error;
      throw e;
    } finally {
      client?.release(rollbackErr);
      release();
    }
    if (!result?.wrote.length) return false;
    // Only a change of what they hold: the daily read of everyone writes the same state again.
    if (result.before.tier !== result.after.tier || result.before.supporter !== result.after.supporter) {
      await deps.effects(viewer, result).catch((e: unknown) => log.warn(`[platform-subs] ${p}: written, but the badge was not updated: ${e instanceof Error ? e.message : String(e)}`));
    }
    return true;
  }

  /** `each` for every id; one that fails never stops the rest, and is said once at the end. */
  async function forAll(ids: readonly string[], each: (id: string) => Promise<boolean>): Promise<number> {
    let written = 0;
    let failed = 0;
    let why = "";
    for (const id of ids) {
      try { if (await each(id)) written++; } catch (e) { failed++; why ||= e instanceof Error ? e.message : String(e); }
    }
    if (failed) throw new Error(`${failed} of ${ids.length} not written: ${why.slice(0, 200)}`);
    return written;
  }

  /** The table changed: every record of this platform takes the tier its stored level counts as now.
   *  No platform is asked; the record's own stamp is kept, so a later read is never the older one. */
  async function retier(p: PlatformProvider): Promise<number> {
    const levels = deps.levels()[p];
    const { rows } = await deps.pool.query<{ external_id: string; provider_status: string; tier: string | null }>(
      `SELECT external_id, provider_status, tier FROM site.subscription_records
        WHERE provider = $1 AND status <> 'ended' AND matrix_id IS NOT NULL`, [p]);
    const moved = rows.filter((r) => (levels[r.provider_status] ?? null) !== r.tier);
    return forAll(moved.map((r) => r.external_id), (id) => observe(p, id, "webhook", (prior) => prior && {
      tier: levels[prior.provider_status] ?? null, status: prior.status, providerStatus: prior.provider_status, renews: prior.renews,
      periodEnd: prior.period_end, accessUntil: prior.access_until, observedAt: new Date(prior.source_event_at),
    }));
  }

  /** Read Twitch about the linked accounts (all, or those among `ids`) and write each one's state.
   *  "no_scope" = the streamer's link does not carry the permission: nothing was asked. */
  async function readTwitch(ids: readonly string[] | null, via: "recheck" | "link" = "recheck"): Promise<{ written: number } | "no_scope"> {
    if (!counts("twitch")) return { written: 0 };
    const linked = await linkedIds("twitch", ids);
    const read = await deps.twitch();
    if (!read) return "no_scope";
    let written = 0;
    for (let i = 0; i < linked.length; i += TWITCH_IDS_PER_READ) {
      const chunk = linked.slice(i, i + TWITCH_IDS_PER_READ);
      const stamp = now();
      const subs = await read(chunk);
      const held = new Set((await deps.pool.query<{ external_id: string }>(
        `SELECT external_id FROM site.subscription_records WHERE provider = 'twitch' AND status <> 'ended' AND external_id = ANY($1::text[])`, [chunk])).rows.map((r) => r.external_id));
      // Linked, not subscribed and never written: nothing is recorded about them.
      written += await forAll(chunk.filter((id) => subs.has(id) || held.has(id)), (id) => observe("twitch", id, via, (prior) => {
        const level = subs.get(id);
        if (level) {
          return { tier: deps.levels().twitch[level] ?? null, status: "active", providerStatus: level, renews: true,
            periodEnd: null, accessUntil: new Date(stamp.getTime() + GRACE_DAYS * DAY_MS), observedAt: stamp };
        }
        return prior && { tier: prior.tier, status: "ended", providerStatus: prior.provider_status, renews: false,
          periodEnd: null, accessUntil: stamp, observedAt: stamp };
      }));
    }
    return { written };
  }

  /** One verified Kick event of this channel. Never shortens what a record already runs to, so a
   *  redelivered, repeated or late event changes nothing. */
  async function kickEvent(e: KickSubs): Promise<number> {
    if (!counts("kick")) return 0;
    return forAll(await linkedIds("kick", e.userIds), (id) => observe("kick", id, "webhook", (prior) => {
      if (prior?.period_end && new Date(prior.period_end).getTime() >= e.periodEnd.getTime()) return null;
      return { tier: deps.levels().kick.sub ?? null, status: "active", providerStatus: "sub", renews: false,
        periodEnd: e.periodEnd, accessUntil: new Date(e.periodEnd.getTime() + KICK_GRACE_DAYS * DAY_MS), observedAt: now() };
    }));
  }

  /** The linked YouTube accounts' last chat line with the member badge, within the 30 days. A person
   *  is written at most once a day however much they chat. Lines from before this person last unlinked
   *  ANOTHER YouTube account are not read: they may be that account's. */
  async function readYouTube(): Promise<number> {
    if (!counts("youtube")) return 0;
    const at = now();
    const { rows } = await deps.pool.query<{ id: string; last: Date }>(
      `SELECT pl.platform_id AS id, line.created_at AS last
         FROM site.platform_links pl
         JOIN LATERAL (SELECT c.created_at FROM stream.chat_log c
                        WHERE c.user_id = pl.canonical_id AND lower(c.platform) = 'youtube' AND c.is_member
                          AND c.created_at > GREATEST($1::timestamptz - make_interval(days => $2), COALESCE((
                            SELECT max(m.marked_at) FROM site.prelink_marks m
                             WHERE m.matrix_id = pl.matrix_id AND m.platform = 'youtube' AND m.kind = 'unlinked' AND m.platform_id <> pl.platform_id), '-infinity'))
                        ORDER BY c.created_at DESC LIMIT 1) line ON true
         LEFT JOIN site.subscription_records r ON r.provider = 'youtube' AND r.external_id = pl.platform_id
        WHERE pl.platform = 'youtube'
          AND (r.id IS NULL OR (r.source_event_at <= $1::timestamptz - interval '1 day'
                                AND r.access_until + interval '1 second' < line.created_at + make_interval(days => $2)))`,
      [at, YOUTUBE_DAYS]);
    const last = new Map(rows.map((r) => [r.id, new Date(r.last)]));
    return forAll([...last.keys()], (id) => observe("youtube", id, "recheck", () => {
      const end = new Date(last.get(id)!.getTime() + YOUTUBE_DAYS * DAY_MS);
      return { tier: deps.levels().youtube.member ?? null, status: "active", providerStatus: "member", renews: false,
        periodEnd: end, accessUntil: end, observedAt: at };
    }));
  }

  return { retier, readTwitch, kickEvent, readYouTube };
}

// ── The loop ────────────────────────────────────────────────────────────────────────────────────

const TICK_MS = 15_000;
/** An event names somebody: this long is waited for the rest of a burst before Twitch is read. */
const HINT_WAIT_MS = 10_000;
/** A session that keeps opening afresh reads everybody at most this often. */
const FRESH_READ_MS = 5 * 60_000;
const EVERY_MS: Record<PlatformProvider, number> = { twitch: DAY_MS, kick: DAY_MS, youtube: 5 * 60_000 };
/** A failed job is tried again after 5, 10, 20, 40 minutes, then hourly. */
const RETRY_FIRST_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
/** Not set up yet (the permission, the Kick app): asked again quietly, so it starts soon after. */
const NOT_READY_MS = 60_000;

type LoopDeps = {
  adapter: () => Promise<Pick<ReturnType<typeof createPlatformSubs>, "retier" | "readTwitch" | "readYouTube">>;
  levels: () => PlatformLevels;
  /** Have Kick send its events (true) or stop (false). "not_set_up" = no Kick app or channel id. */
  kick: (on: boolean) => Promise<"ok" | "not_set_up">;
  /** Whether Kick's events are known to be coming (null = Kick does not count), for the Tiers place. */
  kickState: (coming: boolean | null) => void;
  /** The Twitch event session: `ensure` opens it when there is none, `stop` closes it. */
  session: { ensure: () => Promise<void>; stop: () => void };
  now?: () => number;
  log?: Pick<Console, "log" | "warn">;
};

/** @test-only exported so platformSubsLoop.test.ts drives it with a fake clock; startPlatformSubs
 *  (this file) runs it. A platform that counts for nothing is not touched at all. */
export function createPlatformSubsLoop(d: LoopDeps) {
  const now = d.now ?? (() => Date.now());
  const log = d.log ?? console;
  type Job = { map: string | null; dueAt: number; lastOk: number; failures: number };
  const jobs = Object.fromEntries(PLATFORM_PROVIDERS.map((p) => [p, { map: null, dueAt: 0, lastOk: -Infinity, failures: 0 }])) as Record<PlatformProvider, Job>;
  const hints = new Set<string>();
  let hintedAt = 0;
  let kickOffDue = false;
  let kickOffAt = 0;
  let running = false;
  let dormantSaid = false;
  /** Twitch was read with the permission in place: the event session is wanted. */
  let twitchReady = false;
  let freshSession = false;
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

  function failed(p: PlatformProvider, what: string, e: unknown): void {
    const job = jobs[p];
    const wait = Math.min(RETRY_FIRST_MS * 2 ** job.failures++, RETRY_MAX_MS);
    job.dueAt = now() + wait;
    log.warn(`[platform-subs] ${p}: ${what}: ${why(e)} — tried again in ${Math.round(wait / 60_000)} min`);
  }

  async function run(p: PlatformProvider): Promise<"ok" | "not_ready"> {
    if (p === "kick") {
      const r = await d.kick(true);
      d.kickState(r === "ok");
      return r === "ok" ? "ok" : "not_ready";
    }
    const a = await d.adapter();
    if (p === "youtube") { await a.readYouTube(); return "ok"; }
    // Everybody is about to be read; somebody named meanwhile is read after.
    hints.clear();
    freshSession = false;
    const r = await a.readTwitch(null);
    twitchReady = r !== "no_scope";
    if (r === "no_scope") {
      if (!dormantSaid) { dormantSaid = true; log.log("[platform-subs] twitch: the streamer's Twitch link lacks channel:read:subscriptions — Twitch subscriptions count for nothing until it is reconnected"); }
      return "not_ready";
    }
    dormantSaid = false;
    log.log(`[platform-subs] twitch: ${r.written} subscription(s) written`);
    return "ok";
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const levels = d.levels();
      for (const p of PLATFORM_PROVIDERS) {
        const job = jobs[p];
        const map = platformCounts(levels, p) ? JSON.stringify(levels[p]) : null;
        if (map === null) {
          if (job.map !== null) {
            // Switched to Nothing.
            if (p === "twitch") { d.session.stop(); hints.clear(); twitchReady = false; }
            if (p === "kick") { kickOffDue = true; kickOffAt = 0; d.kickState(null); }
          }
          jobs[p] = { map: null, dueAt: 0, lastOk: -Infinity, failures: 0 };
          continue;
        }
        if (map !== job.map) {
          const fresh = job.map === null;
          if (now() < job.dueAt && job.failures > 0) continue;
          try { await (await d.adapter()).retier(p); } catch (e) { failed(p, "changed table not applied", e); continue; }
          job.map = map;
          job.failures = 0;
          // Kick's subscriptions there do not depend on which tier; the two that are read are read again.
          if (fresh || p !== "kick") job.dueAt = 0;
          if (p === "kick") kickOffDue = false;
        }
        if (p === "twitch" && twitchReady) {
          await d.session.ensure();
          // What happened while there was no session is read, at most every five minutes.
          if (freshSession && !job.failures && now() - job.lastOk >= FRESH_READ_MS) job.dueAt = 0;
          if (hints.size && now() - hintedAt >= HINT_WAIT_MS && now() < job.dueAt) {
            const ids = [...hints];
            hints.clear();
            try { await (await d.adapter()).readTwitch(ids); } catch (e) { failed(p, "not read", e); }
          }
        }
        if (now() < job.dueAt) continue;
        try {
          const r = await run(p);
          if (r === "ok") { job.failures = 0; job.lastOk = now(); }
          job.dueAt = now() + (r === "ok" ? EVERY_MS[p] : NOT_READY_MS);
        } catch (e) {
          if (p === "kick") d.kickState(false);
          failed(p, p === "kick" ? "events not checked" : "not read", e);
        }
      }
      if (kickOffDue && now() >= kickOffAt) {
        try { await d.kick(false); kickOffDue = false; }
        catch (e) { kickOffAt = now() + RETRY_MAX_MS; log.warn(`[platform-subs] kick: its events could not be stopped yet: ${why(e)}`); }
      }
    } finally {
      running = false;
    }
  }

  return {
    tick,
    /** A Twitch event named this person: read them, soon. */
    hint(userId: unknown): void {
      if (typeof userId !== "string" || !/^\d{1,20}$/.test(userId)) return;
      if (!hints.size) hintedAt = now();
      hints.add(userId);
    },
    /** A fresh Twitch event session opened. */
    freshSession(): void { freshSession = true; },
  };
}

// ── The site's binding ──────────────────────────────────────────────────────────────────────────
// Dynamic imports on purpose (paypal.ts's reason): these modules import the `@/` alias or the pool.

async function effects(viewer: string, r: TransitionResult | null): Promise<void> {
  const [{ grantSubscriberBadge }, { invalidateTier }, { notifyBadgesChanged }] = await Promise.all([
    import("../billingServer.ts"), import("../entitlements.ts"), import("../streamApi.ts")]);
  invalidateTier(viewer);
  if (r?.after.supporter) await grantSubscriberBadge(viewer, undefined, r.after.tier);
  void notifyBadgesChanged();
}

const broadcasterToken = async () => (await import("../platformMod/shared.ts")).getBroadcasterToken("twitch", TWITCH_SUBS_SCOPE);

let boundAdapter: ReturnType<typeof createPlatformSubs> | null = null;
async function bound(): Promise<ReturnType<typeof createPlatformSubs>> {
  if (boundAdapter) return boundAdapter;
  const [{ default: pool }, { webhookConnections }, { twitchClientId }] = await Promise.all([
    import("../../../lib/db.ts"), import("../billingConnections.ts"), import("../twitch.ts")]);
  boundAdapter = createPlatformSubs({
    pool, levels: platformLevelsNow, effects, budget: webhookConnections,
    twitch: async () => {
      const cap = await broadcasterToken();
      return cap && ((ids) => readTwitchSubs(ids, cap, twitchClientId()));
    },
  });
  return boundAdapter;
}

/** Kick's webhook route, after the signature check and for this site's own channel. */
export async function onKickSubscription(e: KickSubs): Promise<void> {
  await (await bound()).kickEvent(e);
}

/** A platform account was just linked: a Twitch subscription counts at once. (Kick's next event and
 *  YouTube's next pass find the others.) Never fails the link. */
export async function onPlatformLinked(platform: string, userId: string): Promise<void> {
  if (platform !== "twitch") return;
  try { await (await bound()).readTwitch([userId], "link"); }
  catch (e) { console.warn(`[platform-subs] twitch: a new link was not read yet (${e instanceof Error ? e.message : String(e)}) — the daily read finds it`); }
}

/** The records' half of an unlink (platformUnlink.ts), inside its transaction and under the viewer's
 *  lock: this platform's records of theirs go with the link that tied them to the person. */
export async function releasePlatformRecords(q: (sql: string, params: unknown[]) => Promise<unknown>, matrixId: string, platform: string): Promise<void> {
  if (!(PLATFORM_PROVIDERS as readonly string[]).includes(platform)) return;
  await releaseRecords({ query: q } as unknown as PoolClient, matrixId, platform as PlatformProvider);
}
/** …and, once that is committed, the tier cache and the badge map. */
export async function afterPlatformUnlink(matrixId: string): Promise<void> {
  await effects(matrixId, null).catch((e: unknown) => console.warn(`[platform-subs] after an unlink: ${e instanceof Error ? e.message : String(e)}`));
}

// On globalThis: the loop (instrumentation.ts) and the admin route can be two copies of this module.
const G = globalThis as typeof globalThis & { __kickSubsComing?: boolean | null };
/** Kick counts here, and its subscription events are known not to be coming. */
export const kickEventsMissing = (): boolean => G.__kickSubsComing === false;

async function kickAtKick(on: boolean): Promise<"ok" | "not_set_up"> {
  const [{ kickAppToken }, { instanceString }] = await Promise.all([import("../streamPlatformsServer.ts"), import("../instanceConfigServer.ts")]);
  const broadcasterId = instanceString("platform.kick.userId") ?? "";
  if (!/^\d+$/.test(broadcasterId) || !instanceString("kick.clientId") || !instanceString("kick.clientSecret")) return "not_set_up";
  const token = await kickAppToken();
  if (!token) throw new Error("no Kick app token");
  await (on ? subscribeKick : unsubscribeKick)({ token, broadcasterId });
  return "ok";
}

let started = false;

/** The loop on the site's settings and pool: the first tick half a minute after start, then every
 *  15 s. Started by instrumentation.ts. */
export async function startPlatformSubs(): Promise<void> {
  if (started) return;
  started = true;
  const [{ createTwitchEventSub }, { twitchClientId }] = await Promise.all([import("../twitchEventSub.ts"), import("../twitch.ts")]);
  const condition = (id: string) => ({ broadcaster_user_id: id });
  const session = createTwitchEventSub<{ user_id?: string }>({
    name: "twitch-subs",
    token: broadcasterToken,
    clientId: twitchClientId,
    subscriptions: [
      { type: "channel.subscribe", version: "1", condition },
      { type: "channel.subscription.end", version: "1", condition },
    ],
    onEvent: (_type, e) => loop.hint(e?.user_id),
    onFresh: () => loop.freshSession(),
    words: { dormant: `dormant: Twitch link lacks ${TWITCH_SUBS_SCOPE}`, connected: "EventSub connected" },
  });
  const loop = createPlatformSubsLoop({
    adapter: bound, levels: platformLevelsNow, kick: kickAtKick,
    kickState: (coming) => { G.__kickSubsComing = coming; },
    session,
  });
  const tick = () => void loop.tick().catch((e) => console.error("[platform-subs] tick:", e instanceof Error ? e.message : String(e)));
  setTimeout(tick, 30_000);
  setInterval(tick, TICK_MS);
}
