// The Patreon adapter (task 71; subscription sources S2, spec §5.3 — with the money rules of 2026-11).
//
// Every path that writes a Patreon subscription record is here, and each writes what PATREON says
// now, read with the creator's token (patreonApi.ts) — never a webhook body, never the patron's
// own token, never a viewer's request (state.ts rules (a)–(c), (e)):
//   • link     — after "Link Patreon"'s OAuth proved who the patron is (patreonLink.ts): the link
//                row, then each of their memberships read and written (via "link");
//   • drain    — stream-api's webhook receiver puts a member's id in the inbox
//                (site.subscription_events) after Patreon's signature check; every 15 s the drain
//                reads that member and writes it (via "webhook"). The body holds ids only;
//   • check    — "Check again" (rate-limited) and the daily sweep re-read members (via "recheck");
//   • unlink   — the viewer's own: the link and their Patreon records go (state.ts releaseRecords),
//                which can only remove access.
// Nothing here moves money: the alert, the support bar and the ledger are stream-api's webhook path
// alone (patreon-pledges.js). Linking only says whose those payments are — stream-api resolves a
// linked patron's Patreon user id to their identity (identity.js), as it does a linked Twitch account.
//
// WHO. One Patreon user ↔ one site account (site.subscription_accounts: the key is the Patreon user,
// and one row per service per viewer). A member whose user is not linked is written NOWHERE (no
// unclaimed rows: a patron who never linked has no record here, and linking reads them fresh).
//
// ORDER. The member is read BEFORE a connection is taken, and stamped with the moment the read
// began, so two reads of one member write in the order they were made (the transition function's
// stamp rule drops the older).
//
// Injectable-pool factory (state.ts's shape): a test drives it on a real database with a fake Patreon.
import type { Pool, PoolClient } from "pg";
import type { createConcurrencyGate } from "../concurrencyGate.ts";
import type { PatreonApi } from "../patreonApi.ts";
import { PatreonRefused, PatreonUnavailable, type Lane } from "../patreonApi.ts";
import { isLockTimeout, lockTimeoutSql } from "../lockWait.ts";
import { bindStreamIdentity, HELD_BY_OTHER_SQL } from "../platformAccountLink.ts";
import { memberTag, userTag } from "../patreonLogTag.ts";
import { DELETION_IN_PROGRESS } from "../deletionInProgress.generated.mjs";
import type { UnlinkResult } from "../platformUnlink.ts";
import { releaseRecords, writeTransition, type TransitionResult } from "./state.ts";
import { BILLED_PROVIDERS, subscriptionSources, viewerEntitledSql } from "./entitlement.ts";
import { patreonObservation, type PatreonMember, type PatreonTierMap } from "./patreonRecords.ts";
import { patreonConfigured, patreonTierMap } from "./patreonSettings.ts";
import { clearExpiredBodies } from "./inbox.ts";
import type { Provider } from "./types.ts";

type Gate = ReturnType<typeof createConcurrencyGate>;
type Api = Pick<PatreonApi, "getMember" | "listMembers" | "campaignId">;

export type PatreonDeps = {
  pool: Pool;
  api: () => Promise<Api>;
  tierMap: () => PatreonTierMap;
  sources?: () => readonly Provider[];
  now?: () => Date;
  /** After a commit: the badge, the tier cache, the badge map (idempotent). */
  effects: (viewer: string, r: TransitionResult | null) => Promise<void>;
  /** The stream half of an unlink (platformUnlink.ts unlinkPlatformAccount for 'patreon'). */
  /** The stream side and the site's platform rows (platformUnlink.ts), acting only while THIS unlink's
   *  mark (`guard`) is still the link's state. */
  unlinkStream: (matrixId: string, guard?: { userId: string; mark: string } | null) => Promise<UnlinkResult>;
  /** What refuses an unlink before anything changes (a ban) — asked before the mark. */
  /** What refuses an unlink (a ban), read through `q` — the caller's LOCKED client, never a second
   *  pool connection (round 14: a burst of one person's Unlinks held every connection while the holder
   *  waited for one more). */
  unlinkRefusal?: (matrixId: string, q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<UnlinkResult | null>;
  /** The bound on each advisory-lock wait (lockWait.ts; 15 s). @test-only a test shortens it. */
  lockWaitMs?: number;
  linkBudget: Gate;
  webhookBudget: Gate;
  log?: Pick<Console, "log" | "warn" | "error">;
};

export type ObserveOutcome = "written" | "stale" | "unlinked" | "refused";
export type LinkOutcome =
  | { ok: true; checked: boolean }
  | { ok: false; reason: "taken" | "other_account" | "deleting" | "busy" };
export type CheckOutcome = { ok: true } | { ok: false; reason: "too_soon"; retryInSeconds: number } | { ok: false; reason: "not_linked" | "unavailable" };

/** "Check again" once a minute per person; a search through the campaign for someone with no record
 *  yet, once every five minutes for the whole site. */
const CHECK_EVERY_MS = 60_000;
const SEARCH_EVERY_MS = 5 * 60_000;
/** A sweep or a search reads at most this many pages of 1,000 members. */
const MAX_PAGES = 50;
/** Inbox rows taken per drain tick: at Patreon's pace (patreonApi.ts) about 5 s of reads. */
const DRAIN_BATCH = 8;
/** An inbox row whose member cannot be applied waits 1, 2, 4 … minutes (at most DRAIN_WAIT_MAX_MIN)
 *  between tries, and is given up on after MAX_ATTEMPTS (about 14 hours of tries). */
const MAX_ATTEMPTS = 10;
const DRAIN_WAIT_MAX_MIN = 360;
const MEMBER_ID = /^[A-Za-z0-9-]{1,64}$/;

// LOCK ORDER (stream-api membership-lock.js writes it out): the viewer's lock, then the Patreon user's.
const lockViewer = (c: PoolClient, viewer: string) =>
  c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${viewer}`]);
/** Is this site account's deletion in progress (config/deletion-in-progress.mjs — the one fact)? */
const deletionInProgress = async (c: PoolClient, viewer: string) =>
  (await c.query<{ d: boolean }>(`SELECT ${DELETION_IN_PROGRESS.predicate("$1")} AS d`, [viewer])).rows[0]?.d === true;

/** For a link being unlinked: does this observation only take access AWAY (never grant)? A status that
 *  is not active, or an end of access earlier than the record's. */
function endsAccess(obs: { status: string; accessUntil: Date | null }, prior: { access_until: Date | null; status: string } | null): boolean {
  if (obs.status !== "active") return true;
  return !!(prior && obs.accessUntil && prior.access_until && obs.accessUntil.getTime() < new Date(prior.access_until).getTime());
}

/** After the mark, when the chat service did not answer: true for as long as it stays down. */
const UNLINK_UNDER_WAY = "Unlinking has started but is not finished yet — the site keeps trying and finishes it by itself. You can also press Unlink again.";

/** @test-only exported so patreon.test.ts drives it on a real database with a fake Patreon; the
 *  site's binding (bound(), below) is made from it. */
export function createPatreonSubscriptions(deps: PatreonDeps) {
  const now = () => deps.now?.() ?? new Date();
  const sources = () => deps.sources?.() ?? subscriptionSources();
  const log = deps.log ?? console;

  async function linkedViewer(db: Pick<Pool, "query"> | PoolClient, userId: string): Promise<string | null> {
    const r = await db.query<{ matrix_id: string }>(
      `SELECT matrix_id FROM site.subscription_accounts WHERE provider = 'patreon' AND provider_user_id = $1 AND unlinking_at IS NULL`, [userId]);
    return r.rows[0]?.matrix_id ?? null;
  }
  /** The account whose link to this Patreon user is MARKED unlinking (an unlink under way), or null. */
  async function unlinkingViewer(db: Pick<Pool, "query"> | PoolClient, userId: string): Promise<string | null> {
    const r = await db.query<{ matrix_id: string }>(
      `SELECT matrix_id FROM site.subscription_accounts WHERE provider = 'patreon' AND provider_user_id = $1 AND unlinking_at IS NOT NULL`, [userId]);
    return r.rows[0]?.matrix_id ?? null;
  }
  async function recordOf(db: Pick<Pool, "query"> | PoolClient, memberId: string) {
    const r = await db.query<{ matrix_id: string | null; account_ref: string | null; period_end: Date | null; access_until: Date | null; tier: string | null; status: string }>(
      `SELECT matrix_id, account_ref, period_end, access_until, tier, status FROM site.subscription_records WHERE provider = 'patreon' AND external_id = $1`, [memberId]);
    return r.rows[0] ?? null;
  }

  /** Read one member (unless `preRead` carries it, read at `stamp`), and write it for its linked
   *  viewer through the one transition function; then the effects. */
  async function observe(memberId: string, ctx: { via: "webhook" | "recheck" | "link"; budget: Gate; preRead?: PatreonMember | null; stamp?: Date; lane?: Lane }): Promise<{ outcome: ObserveOutcome; viewer: string | null }> {
    if (!MEMBER_ID.test(memberId)) return { outcome: "refused", viewer: null };
    const api = await deps.api();
    const stamp = ctx.stamp ?? now();
    const member = ctx.preRead !== undefined ? ctx.preRead : await api.getMember(memberId, ctx.lane);
    if (member && member.memberId !== memberId) return { outcome: "refused", viewer: null };
    if (member && member.campaignId !== await api.campaignId()) {
      log.error(`[patreon] REFUSED: member ${memberTag(memberId)} is not of this site's campaign — not written`);
      return { outcome: "refused", viewer: null };
    }
    const before = await recordOf(deps.pool, memberId);
    const userId = member?.userId ?? before?.account_ref ?? null;
    // A link marked unlinking still ENDS access on bad news (a refund, a decline, a cancellation): an
    // unlink under way must never keep a refunded period entitled. It never GRANTS (endOnly below).
    const live = userId ? await linkedViewer(deps.pool, userId) : null;
    const viewer = live ?? (userId ? await unlinkingViewer(deps.pool, userId) : null);
    const endOnly = !live;
    if (!viewer) return { outcome: "unlinked", viewer: null };

    const release = await ctx.budget.acquire();
    if (!release) throw new PatreonUnavailable("connection budget full; tried again later");
    let client: PoolClient | null = null;
    let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
    let result: TransitionResult;
    try {
      client = await deps.pool.connect();
      await client.query("BEGIN");
      await client.query(lockTimeoutSql(deps.lockWaitMs));
      await lockViewer(client, viewer);
      // Under the viewer's lock: still theirs? An unlink that won the race leaves nothing to write.
      if ((endOnly ? await unlinkingViewer(client, userId!) : await linkedViewer(client, userId!)) !== viewer) {
        await client.query("ROLLBACK");
        return { outcome: "unlinked", viewer: null };
      }
      // …and not being deleted: nothing is written about a person whose deletion is in progress (the
      // deletion's site transaction takes this same lock first, so one waits for the other).
      if (await deletionInProgress(client, viewer)) {
        await client.query("ROLLBACK");
        return { outcome: "unlinked", viewer: null };
      }
      // The record as it stands, under the viewer's lock (every writer of it takes that lock): a free
      // trial keeps only the period and tier this record says were paid for (patreonRecords.ts).
      const prior = await recordOf(client, memberId);
      const obs = patreonObservation(member, { memberId, tierMap: deps.tierMap(), observedAt: stamp,
        prior: prior ? { periodEnd: prior.period_end, tier: prior.tier, status: prior.status } : null });
      if (endOnly && !endsAccess(obs, prior)) {
        await client.query("ROLLBACK");
        return { outcome: "unlinked", viewer: null };
      }
      result = await writeTransition(client, { via: ctx.via, viewer, observations: [obs], sources: sources() });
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
    if (result.wrote.length) await deps.effects(viewer, result);
    return { outcome: result.wrote.length ? "written" : result.refused.length ? "refused" : "stale", viewer };
  }

  /** "Link Patreon", after the OAuth round trip proved the patron's Patreon user and named their
   *  memberships of this campaign (patreonLink.ts). The link is identity only; what the membership
   *  gives is read from Patreon with the creator's token and written. */
  async function link(a: { matrixId: string; userId: string; memberIds: string[] }): Promise<LinkOutcome> {
    const client = await deps.pool.connect();
    let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
    try {
      await client.query("BEGIN");
      await client.query(lockTimeoutSql(deps.lockWaitMs));
      await lockViewer(client, a.matrixId);
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:patreon:${a.userId}`]);
      if (await deletionInProgress(client, a.matrixId)) { await client.query("ROLLBACK"); return { ok: false, reason: "deleting" }; }
      // The link row as it stands, marked or not: a link being unlinked is still its account's until
      // that unlink deletes it — HELD for everyone but a re-link by that same account.
      const holder = (await client.query<{ matrix_id: string }>(
        `SELECT matrix_id FROM site.subscription_accounts WHERE provider = 'patreon' AND provider_user_id = $1`, [a.userId])).rows[0]?.matrix_id ?? null;
      // Another site account holds this Patreon user — by its membership link, by a credit identity
      // bound to it, or a deleted account that left it restricted. Answered the same either way.
      const other = holder && holder !== a.matrixId ? holder
        : (await client.query<{ matrix_id: string }>(HELD_BY_OTHER_SQL, ["patreon", a.userId, a.matrixId])).rows[0]?.matrix_id ?? null;
      if (other) { await client.query("ROLLBACK"); return { ok: false, reason: "taken" }; }
      const mine = (await client.query<{ provider_user_id: string }>(
        `SELECT provider_user_id FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [a.matrixId])).rows[0];
      if (mine && mine.provider_user_id !== a.userId) { await client.query("ROLLBACK"); return { ok: false, reason: "other_account" }; }
      // (Linking again while an unlink of the same link is unfinished takes it back.) The next step
      // binds the identity: it runs only when THIS row is written — no row, no binding.
      const wrote = await client.query(
        `INSERT INTO site.subscription_accounts (provider, provider_user_id, matrix_id, linked_via)
         VALUES ('patreon', $1, $2, 'oauth')
         ON CONFLICT (provider, provider_user_id) DO UPDATE SET unlinking_at = NULL WHERE site.subscription_accounts.matrix_id = EXCLUDED.matrix_id`, [a.userId, a.matrixId]);
      if (wrote.rowCount !== 1) { await client.query("ROLLBACK"); return { ok: false, reason: "taken" }; }
      // Payments credited to this Patreon user before the link are theirs now too: the identity they
      // were credited to is bound to the person, the way a linked Twitch account's is
      // (site.platform_links; stream-api reads both). No ledger row is touched.
      await bindStreamIdentity(client, a.matrixId, "patreon", a.userId);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
      // Another holder kept a lock past the bound: nothing was written; "busy, try again".
      if (isLockTimeout(e)) { rollbackErr ??= e as Error; return { ok: false, reason: "busy" }; }
      throw e;
    } finally {
      client.release(rollbackErr);
    }
    log.log(`[patreon] linked user=${userTag(a.userId)} memberships=${a.memberIds.length}`);
    let checked = true;
    for (const id of a.memberIds) {
      try { await observe(id, { via: "link", budget: deps.linkBudget }); }
      catch (e) { checked = false; log.warn(`[patreon] link: membership ${memberTag(id)} not read yet (${e instanceof Error ? e.message : String(e)}) — the next check reads it`); }
    }
    return { ok: true, checked };
  }

  /** The viewer's own Unlink: ONE durable intent that a restart finishes.
   *   1. Under the viewer's and the Patreon user's locks (membership-lock.js has the order) the link is
   *      MARKED unlinking (`unlinking_at`): from then on the link resolves to nobody (stream-api
   *      resolveViaLinkedAccount and observe below skip it), and the panel still shows it with Unlink.
   *   2. The stream identity is separated (fails closed: nothing is undone; the intent stays).
   *   3. Under the same locks the link row and the person's Patreon records go.
   *  A process that dies between the steps leaves the intent; the loop (finishUnlinks) carries it out,
   *  and the person can press Unlink again. Until step 2 has run, a payment of that Patreon user still
   *  follows the identity link the person had (stream.links) — as one a moment before the Unlink would. */
  async function unlink(matrixId: string): Promise<UnlinkResult> {
    /** One step under the viewer's and the Patreon user's locks. A connection whose ROLLBACK failed is
     *  destroyed, never returned (its transaction's end is not known). */
    async function locked<T>(fn: (c: PoolClient, userId: string | null) => Promise<T>): Promise<T> {
      const client = await deps.pool.connect();
      let rollbackErr: Error | undefined;
      try {
        await client.query("BEGIN");
        await client.query(lockTimeoutSql(deps.lockWaitMs));
        await lockViewer(client, matrixId);
        const userId = (await client.query<{ provider_user_id: string }>(
          `SELECT provider_user_id FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows[0]?.provider_user_id ?? null;
        if (userId) await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:patreon:${userId}`]);
        const out = await fn(client, userId);
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
        // A lock wait cut at the bound (lockWait.ts): the connection is destroyed, never returned.
        if (isLockTimeout(e)) rollbackErr ??= e as Error;
        throw e;
      } finally {
        client.release(rollbackErr);
      }
    }
    /** A step whose lock wait ran out (lockWait.ts) wrote nothing: before the mark the person is told
     *  "busy"; after it the unlink is under way (the loop carries it on). */
    const BUSY: UnlinkResult = { ok: false, status: 503, error: "Busy right now — nothing was changed. Try again in a moment." };
    const busyAs = async <T,>(work: Promise<T>, said: UnlinkResult): Promise<T | { busy: UnlinkResult }> => {
      try { return await work; } catch (e) { if (isLockTimeout(e)) return { busy: said }; throw e; }
    };
    const isBusy = (x: unknown): x is { busy: UnlinkResult } => typeof x === "object" && x !== null && "busy" in x;
    /** After a step of this unlink did not act: what happened to the link meanwhile? 'gone' = another
     *  run of this same unlink (the person's press and the loop, racing) finished it; 'ours' = still
     *  carrying this unlink's mark — LEFT in place (never cleared: another run may be past the chat-side
     *  step), so the loop finishes it; 'relinked' = the same account linked it again. Reads only. */
    const settle = (mark: string) => locked(async (c) => {
      const row = (await c.query<{ mark: string | null }>(
        `SELECT unlinking_at::text AS mark FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows[0];
      if (!row) return "gone" as const;
      return row.mark === mark ? "ours" as const : "relinked" as const;
    });
    const LINKED_AGAIN: UnlinkResult = { ok: false, status: 409, error: "Linked again meanwhile — nothing was unlinked." };
    // Accepted or refused is decided HERE, in the one locked step that writes the mark, from the mark
    // read under that same lock (the re-reviewer's race on 498d857d: a mark read outside the lock could
    // be gone — a re-link — and a ban placed, before the write). A link that already carries a mark was
    // ACCEPTED: every run of it (the person's press, the loop) carries it to the end without asking
    // again, so a refusal never takes a mark out from under a run already past the chat-side step
    // (the reviewer's should-fix on 1f87294c). Otherwise everything that can refuse (a ban) is asked
    // now, and a refused unlink writes nothing. Finishing an accepted unlink after a ban opens no way
    // out of it: stream-api carries an active ban onto the identity it separates (identity.js, 'carried').
    // The mark is THIS unlink's token: every later step acts only while the row still carries it (a
    // re-link by the same account takes it off, and then no later step of this unlink does anything).
    const decided = await busyAs(locked(async (c, userId): Promise<{ refused: UnlinkResult } | { marked: { userId: string; mark: string } | null }> => {
      const accepted = (await c.query<{ m: boolean }>(
        `SELECT unlinking_at IS NOT NULL AS m FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows[0]?.m === true;
      if (!accepted) {
        // On THIS locked client — never a second pool connection while the locks are held (round 14).
        const refusal = await deps.unlinkRefusal?.(matrixId, (sql, params) => c.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>);
        if (refusal) return { refused: refusal };
      }
      const r = await c.query<{ mark: string }>(
        `UPDATE site.subscription_accounts SET unlinking_at = COALESCE(unlinking_at, clock_timestamp())
          WHERE provider = 'patreon' AND matrix_id = $1 RETURNING unlinking_at::text AS mark`, [matrixId]);
      return { marked: r.rows[0] && userId ? { userId, mark: r.rows[0].mark } : null };
    }), BUSY);
    if (isBusy(decided)) return decided.busy;
    if ("refused" in decided) return decided.refused;
    const marked = decided.marked;
    const stream = await deps.unlinkStream(matrixId, marked);
    if (!stream.ok) {
      if (!marked) return stream;
      // The chat service did not answer: the unlink is under way and the loop keeps trying it; the
      // words say exactly that (it may take longer than a minute if the chat service stays down).
      if (stream.status === 503) return { ok: false, status: 503, error: UNLINK_UNDER_WAY };
      // A step refused or found the mark gone: the words follow what happened to the link.
      const now = await busyAs(settle(marked.mark), { ok: false, status: 503, error: UNLINK_UNDER_WAY });
      if (isBusy(now)) return now.busy;
      if (now === "gone") return { ok: true };
      if (now === "relinked") return LINKED_AGAIN;
      return { ok: false, status: 503, error: UNLINK_UNDER_WAY }; // 'ours': still under way; the loop carries it on
    }
    // The last step releases the records only if it removed the marked link: a re-link by the same
    // account meanwhile took the mark back, and then nothing is released.
    const released = await busyAs(locked(async (c) => {
      // (Nothing was linked: nothing to delete, and any Patreon records of theirs are released.)
      const still = !marked || (await c.query(
        `DELETE FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1 AND unlinking_at = $2::timestamptz`, [matrixId, marked.mark])).rowCount === 1;
      if (still) return releaseRecords(c, matrixId, "patreon", sources());
      // Nothing deleted: another run of this unlink finished it (no row left), or a re-link.
      const left = (await c.query(`SELECT 1 FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rowCount ?? 0;
      return left ? null : ("gone" as const);
    }), marked ? { ok: false, status: 503, error: UNLINK_UNDER_WAY } : BUSY);
    if (isBusy(released)) return released.busy;
    if (released === "gone") return { ok: true };
    if (released === null) return LINKED_AGAIN;
    log.log(`[patreon] unlinked; ${released} record(s) released`);
    await deps.effects(matrixId, null);
    return { ok: true };
  }

  /** Unlinks a restart (or a failed stream step) left half-done: carried out again, oldest first.
   *  Run by the loop every tick (it needs no Patreon call). */
  async function finishUnlinks(): Promise<number> {
    const { rows } = await deps.pool.query<{ matrix_id: string }>(
      `SELECT matrix_id FROM site.subscription_accounts WHERE provider = 'patreon' AND unlinking_at < now() - interval '30 seconds'
        ORDER BY unlinking_at LIMIT 20`);
    let done = 0;
    for (const r of rows) {
      const out = await unlink(r.matrix_id).catch((e) => { log.warn(`[patreon] an unfinished unlink could not be finished yet: ${e instanceof Error ? e.message : String(e)}`); return null; });
      if (out?.ok) done++;
    }
    if (done) log.log(`[patreon] ${done} unfinished unlink(s) finished`);
    return done;
  }

  const lastCheck = new Map<string, number>();
  let lastSearch = 0;

  /** Every page of the campaign's members, `onPage` for each; at most MAX_PAGES. */
  async function eachPage(onPage: (members: PatreonMember[], stamp: Date) => Promise<boolean | void>, lane?: Lane): Promise<void> {
    const api = await deps.api();
    let cursor: string | null = null;
    for (let i = 0; i < MAX_PAGES; i++) {
      const stamp = now();
      const page = await api.listMembers(cursor, lane);
      if ((await onPage(page.members, stamp)) === true || !page.next) return;
      cursor = page.next;
    }
    log.warn(`[patreon] the campaign has more than ${MAX_PAGES * 1000} members; the rest were not read`);
  }

  /** "Check again": re-read what Patreon says of this person's membership now. */
  async function check(matrixId: string): Promise<CheckOutcome> {
    const t = now().getTime();
    const last = lastCheck.get(matrixId) ?? 0;
    if (t - last < CHECK_EVERY_MS) return { ok: false, reason: "too_soon", retryInSeconds: Math.ceil((CHECK_EVERY_MS - (t - last)) / 1000) };
    const linked = (await deps.pool.query<{ provider_user_id: string }>(
      `SELECT provider_user_id FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows[0];
    if (!linked) return { ok: false, reason: "not_linked" };
    lastCheck.set(matrixId, t);
    if (lastCheck.size > 10_000) lastCheck.clear();
    try {
      const held = (await deps.pool.query<{ external_id: string }>(
        `SELECT external_id FROM site.subscription_records WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows;
      for (const r of held) await observe(r.external_id, { via: "recheck", budget: deps.linkBudget, lane: "viewer" });
      if (held.length) return { ok: true };
      // No membership known yet (they joined after linking): look for them in the campaign.
      if (t - lastSearch < SEARCH_EVERY_MS) return { ok: false, reason: "too_soon", retryInSeconds: Math.ceil((SEARCH_EVERY_MS - (t - lastSearch)) / 1000) };
      lastSearch = t;
      await eachPage(async (members, stamp) => {
        const m = members.find((x) => x.userId === linked.provider_user_id);
        if (!m) return false;
        await observe(m.memberId, { via: "recheck", budget: deps.linkBudget, preRead: m, stamp, lane: "viewer" });
        return true;
      }, "viewer");
      return { ok: true };
    } catch (e) {
      if (e instanceof PatreonUnavailable || e instanceof PatreonRefused) {
        log.warn(`[patreon] check: ${e.message}`);
        return { ok: false, reason: "unavailable" };
      }
      throw e;
    }
  }

  /** The daily sweep (and after the streamer changes the tier map): every linked patron's
   *  membership, read in pages; a held record Patreon no longer lists is read alone (gone → ended). */
  /** A failure for ONE member, or for all of them? A site-wide refusal (the client, the creator's
   *  token, the campaign) stops the caller — every read fails until the owner fixes it. */
  const isSiteWide = (e: unknown) => e instanceof PatreonRefused && e.siteWide;
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

  /** The daily sweep (and after the streamer changes the tier map): every linked patron's
   *  membership, read in pages; a held record Patreon no longer lists is read alone (gone → ended).
   *  One member's failure never stops the rest: it is counted, `failed` (could not be read or written
   *  now — the caller runs the sweep again later) or `refused` (Patreon refuses that member). A page
   *  that cannot be read, or a site-wide refusal, throws: the sweep did not finish. */
  async function sweep(): Promise<{ written: number; failed: number; refused: number }> {
    const out = { written: 0, failed: 0, refused: 0 };
    const linked = new Set((await deps.pool.query<{ provider_user_id: string }>(
      `SELECT provider_user_id FROM site.subscription_accounts WHERE provider = 'patreon'`)).rows.map((r) => r.provider_user_id));
    if (!linked.size) return out;
    const one = async (memberId: string, ctx: Parameters<typeof observe>[1]) => {
      try {
        if ((await observe(memberId, ctx)).outcome === "written") out.written++;
      } catch (e) {
        if (isSiteWide(e)) throw e;
        if (e instanceof PatreonRefused) { out.refused++; log.warn(`[patreon-sweep-member] member=${memberTag(memberId)} refused by Patreon — left as it was: ${why(e)}`); }
        else { out.failed++; log.warn(`[patreon-sweep-member] member=${memberTag(memberId)} not read or written now (${why(e)}) — the sweep runs again`); }
      }
    };
    const seen = new Set<string>();
    await eachPage(async (members, stamp) => {
      for (const m of members) {
        if (!m.userId || !linked.has(m.userId)) continue;
        seen.add(m.memberId);
        await one(m.memberId, { via: "recheck", budget: deps.webhookBudget, preRead: m, stamp });
      }
    });
    const held = (await deps.pool.query<{ external_id: string }>(
      `SELECT external_id FROM site.subscription_records WHERE provider = 'patreon' AND matrix_id IS NOT NULL`)).rows;
    for (const r of held) {
      if (!seen.has(r.external_id)) await one(r.external_id, { via: "recheck", budget: deps.webhookBudget });
    }
    return out;
  }

  /** One drain tick: the oldest inbox rows that are due, each member read once and written; each row
   *  marked. A row whose member fails is never in the way of the rows behind it:
   *    • Patreon refuses that member → `failed:refused`, a `[patreon-inbox-failed]` journal line;
   *    • Patreon cannot be asked now → that row waits (attempts + a growing wait, DRAIN_WAIT) and the
   *      tick ends (more reads would only add to a rate limit or an outage);
   *    • anything else for that member (a database fault in its write) → that row waits; the tick goes on;
   *    • after MAX_ATTEMPTS tries → `failed:gave up`, a `[patreon-inbox-gave-up]` line (the daily
   *      sweep still reads that patron; the Admin card counts these).
   *  A site-wide refusal throws with nothing marked: every row waits for the owner's fix. */
  async function drain(): Promise<{ rows: number; stopped: boolean }> {
    const rows = (await deps.pool.query<{ event_id: string; external_id: string | null; attempts: number }>(
      `SELECT event_id, external_id, attempts FROM site.subscription_events
        WHERE provider = 'patreon' AND applied_at IS NULL AND outcome IS NULL
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
        ORDER BY received_at LIMIT ${DRAIN_BATCH}`)).rows;
    const byMember = new Map<string, { ids: string[]; attempts: number }>();
    for (const r of rows) {
      const k = r.external_id && MEMBER_ID.test(r.external_id) ? r.external_id : "";
      const g = byMember.get(k) ?? { ids: [], attempts: 0 };
      g.ids.push(r.event_id);
      g.attempts = Math.max(g.attempts, r.attempts);
      byMember.set(k, g);
    }
    const mark = (ids: string[], outcome: string) => deps.pool.query(
      `UPDATE site.subscription_events SET applied_at = now(), outcome = $2, body = NULL
        WHERE provider = 'patreon' AND event_id = ANY($1::text[])`, [ids, outcome]);
    const later = async (memberId: string, g: { ids: string[]; attempts: number }, e: unknown) => {
      if (g.attempts + 1 >= MAX_ATTEMPTS) {
        await mark(g.ids, "failed:gave up");
        log.error(`[patreon-inbox-gave-up] member=${memberTag(memberId)} after ${MAX_ATTEMPTS} tries (${why(e)}) — the daily sweep still reads this patron; Check again reads them now`);
        return;
      }
      await deps.pool.query(
        `UPDATE site.subscription_events SET attempts = attempts + 1,
                next_attempt_at = now() + make_interval(mins => LEAST($2::int, power(2, attempts)::int))
          WHERE provider = 'patreon' AND event_id = ANY($1::text[])`, [g.ids, DRAIN_WAIT_MAX_MIN]);
      log.warn(`[patreon] inbox: member=${memberTag(memberId)} not applied now (${why(e)}) — tried again later`);
    };
    for (const [memberId, g] of byMember) {
      if (!memberId) { await mark(g.ids, "failed:no member id"); continue; }
      try {
        const { outcome } = await observe(memberId, { via: "webhook", budget: deps.webhookBudget });
        await mark(g.ids, outcome === "written" ? "applied" : outcome === "stale" ? "stale" : outcome === "unlinked" ? "ignored" : "failed:refused");
      } catch (e) {
        if (isSiteWide(e)) throw e;
        if (e instanceof PatreonRefused) {
          await mark(g.ids, "failed:refused");
          log.error(`[patreon-inbox-failed] member=${memberTag(memberId)} refused by Patreon (${why(e)}) — not applied; Check again or the daily sweep reads them`);
          continue;
        }
        await later(memberId, g, e);
        if (e instanceof PatreonUnavailable) return { rows: rows.length, stopped: true };
      }
    }
    return { rows: rows.length, stopped: false };
  }

  return { observe, link, unlink, finishUnlinks, check, sweep, drain };
}

// ── The site's binding ──────────────────────────────────────────────────────────────────────────
// Dynamic imports on purpose (paypal.ts's reason): these modules import the `@/` alias or the pool,
// which plain node --test cannot load; the tests inject their own.

let boundAdapter: ReturnType<typeof createPatreonSubscriptions> | null = null;
async function bound(): Promise<ReturnType<typeof createPatreonSubscriptions>> {
  if (boundAdapter) return boundAdapter;
  const [{ default: pool }, { patreonApi }, { patreonTierMap }, { checkoutConnections, webhookConnections }] = await Promise.all([
    import("../../../lib/db.ts"), import("../patreonApi.ts"), import("./patreonSettings.ts"), import("../billingConnections.ts")]);
  boundAdapter = createPatreonSubscriptions({
    pool,
    api: patreonApi,
    tierMap: patreonTierMap,
    effects: async (viewer, r) => {
      const [{ grantSubscriberBadge }, { invalidateTier }, { notifyBadgesChanged }] = await Promise.all([
        import("../billingServer.ts"), import("../entitlements.ts"), import("../streamApi.ts")]);
      if (r?.after.supporter) await grantSubscriberBadge(viewer, undefined, r.after.tier);
      invalidateTier(viewer);
      void notifyBadgesChanged();
    },
    // The ban is read on the caller's locked client (unlink's step passes it), never the pool.
    unlinkRefusal: async (matrixId, q) => {
      const { unlinkRefusal } = await import("../platformUnlink.ts");
      return unlinkRefusal(matrixId, q);
    },
    unlinkStream: async (matrixId, guard) => {
      const [{ unlinkPlatformAccount, transactionOn }, { streamApiFetch }, { decToken }] = await Promise.all([
        import("../platformUnlink.ts"), import("../streamApi.ts"), import("../tokenCrypto.ts")]);
      return unlinkPlatformAccount(matrixId, "patreon", {
        // unlink() above asked the refusal before its first mark; an accepted unlink is not asked again.
        refusalAsked: true,
        query: (sql, params) => pool.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>,
        transaction: transactionOn(pool),
        // Every step acts only while THIS unlink's mark is the link's state (a re-link takes it off):
        // stream-api checks it under the Patreon user's lock, the removals below under theirs.
        streamUnlink: async (body) => (await streamApiFetch("/identity/unlink", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(guard ? { ...body, membershipMark: guard.mark } : body) })).status,
        stillWanted: guard ? async (q) => (await q(
          `SELECT 1 FROM site.subscription_accounts WHERE provider = 'patreon' AND provider_user_id = $1 AND matrix_id = $2 AND unlinking_at = $3::timestamptz`,
          [guard.userId, matrixId, guard.mark])).rows.length === 1 : undefined,
        // A Patreon link stores no token of the patron's: there is nothing to revoke.
        revoke: async () => {},
        decrypt: decToken,
      });
    },
    linkBudget: checkoutConnections,
    webhookBudget: webhookConnections,
  });
  return boundAdapter;
}

/** "Link Patreon"'s last step (patreonLink.ts finishLink). */
export async function linkPatreon(a: { matrixId: string; userId: string; memberIds: string[] }): Promise<LinkOutcome> {
  return (await bound()).link(a);
}
/** The viewer's own Unlink (DELETE /api/billing/patreon). */
export async function unlinkPatreon(matrixId: string): Promise<UnlinkResult> {
  return (await bound()).unlink(matrixId);
}
/** "Check again" (POST /api/billing/patreon/check). */
export async function checkPatreon(matrixId: string): Promise<CheckOutcome> {
  return (await bound()).check(matrixId);
}

/** What a person's Patreon link gives here, for the Linked accounts row and the Support panel. */
export type PatreonStatus = {
  /** "Link Patreon" is set up on this site. */
  offered: boolean;
  /** A Patreon tier gives something here (the streamer mapped one). */
  perksOn: boolean;
  linkedAt: string | null;
  /** An Unlink of theirs did not finish (the site finishes it; pressing Unlink again does too). */
  unlinking: boolean;
  /** Their membership as the site last read it, or null (none read yet / not a patron). */
  membership: { status: string; tier: string | null; renews: boolean; periodEnd: string | null; accessUntil: string | null; entitles: boolean } | null;
  /** Supporter through Patreon AND through a subscription the site bills (card, PayPal). */
  payingTwice: boolean;
};

/** @test-only exported for patreonStatus.test.ts (a real database); patreonStatusFor below is its caller. */
export async function readPatreonStatus(db: Pick<Pool, "query">, matrixId: string, s: { offered: boolean; perksOn: boolean; billedSources: readonly Provider[] }): Promise<PatreonStatus> {
  const link = (await db.query<{ linked_at: Date; unlinking: boolean }>(
    `SELECT linked_at, unlinking_at IS NOT NULL AS unlinking FROM site.subscription_accounts WHERE provider = 'patreon' AND matrix_id = $1`, [matrixId])).rows[0];
  const rec = (await db.query<{ status: string; tier: string | null; renews: boolean; period_end: Date | null; access_until: Date | null }>(
    `SELECT r.status, r.tier, r.renews, r.period_end, r.access_until FROM site.subscription_records r
      WHERE r.provider = 'patreon' AND r.matrix_id = $1 ORDER BY r.updated_at DESC LIMIT 1`, [matrixId])).rows[0];
  // Through the one fragment: what Patreon gives them NOW, with the switch as it stands.
  const entitles = rec ? (await db.query<{ e: boolean }>(`SELECT ${viewerEntitledSql("$1", "$2")} AS e`, [matrixId, s.perksOn ? ["patreon"] : []])).rows[0]?.e === true : false;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const membership = rec ? { status: rec.status, tier: rec.tier, renews: rec.renews, periodEnd: iso(rec.period_end), accessUntil: iso(rec.access_until), entitles } : null;
  const payingTwice = entitles && s.billedSources.length > 0
    && (await db.query<{ e: boolean }>(`SELECT ${viewerEntitledSql("$1", "$2")} AS e`, [matrixId, s.billedSources])).rows[0]?.e === true;
  return { offered: s.offered, perksOn: s.perksOn, linkedAt: link ? new Date(link.linked_at).toISOString() : null, unlinking: link?.unlinking === true, membership, payingTwice };
}

export async function patreonStatusFor(matrixId: string): Promise<PatreonStatus> {
  const [{ default: pool }, { patreonConfigured, patreonPerksOn }] = await Promise.all([
    import("../../../lib/db.ts"), import("./patreonSettings.ts")]);
  const billedSources = subscriptionSources().filter((p) => BILLED_PROVIDERS.includes(p));
  return readPatreonStatus(pool, matrixId, { offered: patreonConfigured(), perksOn: patreonPerksOn(), billedSources });
}

const DRAIN_EVERY_MS = 15_000;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const HOUSEKEEP_EVERY_MS = 60 * 60 * 1000;
/** A failed (or unfinished) sweep is tried again after 5, 10, 20, 40 minutes, then hourly. */
const SWEEP_RETRY_FIRST_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;

type LoopDeps = {
  adapter: () => Promise<{ sweep(): Promise<{ written: number; failed: number; refused: number }>; drain(): Promise<{ rows: number; stopped: boolean }> }>;
  configured: () => boolean;
  /** The tier map as a stable string: a change re-reads every linked patron. */
  tierMapKey: () => string;
  /** Hourly: expired bodies, old ignored rows; with linking not set up, unread rows marked ignored. */
  housekeep: (configured: boolean) => Promise<void>;
  /** Every tick: unlinks a restart left half-done (they need no Patreon call). */
  finishUnlinks?: () => Promise<number>;
  now?: () => number;
  log?: Pick<Console, "log" | "warn" | "error">;
};

/** @test-only exported so patreonLoop.test.ts drives it with a fake clock; startPatreon (this file) runs it.
 *  The background loop's one tick, as a factory a test drives with a fake clock.
 *  The drain runs first, every tick. A sweep is DUE on a fresh process (a change made while it was
 *  down), after the tier map changes, after linking is switched on, and a day after the last one that
 *  FINISHED; it stays due until one finishes — a failed or unfinished one waits 5, 10, 20, 40
 *  minutes, then hourly; a site-wide refusal (the client, the creator's token) waits an hour. */
export function createPatreonLoop(d: LoopDeps) {
  const now = d.now ?? (() => Date.now());
  const log = d.log ?? console;
  let sweepDue = true;
  let sweepRetryAt = 0;
  let sweepFailures = 0;
  let lastSweepOk = 0;
  let drainPausedUntil = 0;
  let lastHouse = -Infinity;
  let lastMap: string | null = null;
  let wasConfigured = false;
  let running = false;
  const refusedWords = "Patreon REFUSED — check the client and the creator token in Admin → Payments → Ko-fi, Patreon, Streamlabs";
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const t = now();
      if (d.finishUnlinks) await d.finishUnlinks().catch((e) => log.warn(`[patreon] unfinished unlinks: ${msg(e)}`));
      const configured = d.configured();
      if (t - lastHouse >= HOUSEKEEP_EVERY_MS) {
        lastHouse = t;
        await d.housekeep(configured).catch((e) => log.warn(`[patreon] housekeeping failed: ${msg(e)}`));
      }
      if (!configured) { wasConfigured = false; return; }
      if (!wasConfigured) sweepDue = true;
      wasConfigured = true;
      const map = d.tierMapKey();
      if (lastMap !== null && map !== lastMap) sweepDue = true;
      lastMap = map;
      if (t - lastSweepOk >= SWEEP_EVERY_MS) sweepDue = true;
      const a = await d.adapter();

      if (t >= drainPausedUntil) {
        try {
          for (;;) {
            const r = await a.drain();
            if (r.rows === 0 || r.stopped || now() - t >= DRAIN_EVERY_MS - 2_000) break;
          }
        } catch (e) {
          const site = e instanceof PatreonRefused && e.siteWide;
          drainPausedUntil = now() + (site ? RETRY_MAX_MS : SWEEP_RETRY_FIRST_MS);
          log.error(`[patreon] inbox: ${site ? refusedWords : "could not be applied"}: ${msg(e)} — the inbox waits ${site ? "an hour" : "five minutes"}`);
        }
      }

      if (sweepDue && t >= sweepRetryAt) {
        let failure: unknown = null;
        let result: { written: number; failed: number; refused: number } | null = null;
        try { result = await a.sweep(); if (result.failed > 0) failure = new Error(`${result.failed} member(s) could not be read or written`); }
        catch (e) { failure = e; }
        if (failure) {
          sweepFailures++;
          const site = failure instanceof PatreonRefused && failure.siteWide;
          const wait = site ? RETRY_MAX_MS : Math.min(SWEEP_RETRY_FIRST_MS * 2 ** (sweepFailures - 1), RETRY_MAX_MS);
          sweepRetryAt = now() + wait;
          log.error(`[patreon] sweep ${site ? refusedWords : "did not finish"}: ${msg(failure)} — tried again in ${Math.round(wait / 60_000)} min`);
        } else {
          sweepDue = false;
          sweepFailures = 0;
          lastSweepOk = t;
          log.log(`[patreon] sweep: ${result!.written} membership(s) written${result!.refused ? `, ${result!.refused} refused by Patreon` : ""}`);
        }
      }
    } finally {
      running = false;
    }
  }
  return { tick };
}

/** Hourly housekeeping of the Patreon inbox. Bodies past 30 days go (inbox.ts); rows not applied
 *  (ignored, failed, never applied) are deleted after 30 days, applied ones after 180. With linking NOT set up nothing reads the inbox, so its unread rows are
 *  marked ignored at once (and go with the others) — they cannot pile up; turned on later, the first
 *  sweep reads every linked patron fresh, so nothing those rows said is needed.
 *  @test-only exported so patreon.test.ts runs it on a real database; startPatreon (this file) calls it. */
export async function patreonHousekeep(db: Pick<Pool, "query">, configured: boolean): Promise<void> {
  await clearExpiredBodies(db as Parameters<typeof clearExpiredBodies>[0]);
  if (!configured) {
    await db.query(`UPDATE site.subscription_events SET applied_at = now(), outcome = 'ignored', body = NULL
      WHERE provider = 'patreon' AND applied_at IS NULL AND outcome IS NULL`);
  }
  // Kept at most 30 days unless applied (ignored, failed, never applied); applied ones 180 days. The
  // daily sweep is what keeps state right, not an old row.
  await db.query(`DELETE FROM site.subscription_events WHERE provider = 'patreon' AND (
      (received_at < now() - interval '30 days' AND (outcome IS NULL OR outcome NOT IN ('applied', 'stale')))
      OR received_at < now() - interval '180 days')`);
}

let started = false;

/** The loop on the site's settings and pool: the first tick a minute after start, then every 15 s.
 *  Started by instrumentation.ts. */
export function startPatreon(): void {
  if (started) return;
  started = true;
  const loop = createPatreonLoop({
    adapter: bound,
    configured: patreonConfigured,
    tierMapKey: () => JSON.stringify(patreonTierMap()),
    housekeep: async (configured) => patreonHousekeep((await import("../../../lib/db.ts")).default, configured),
    finishUnlinks: async () => (await bound()).finishUnlinks(),
  });
  setTimeout(() => { void loop.tick().catch((e) => console.error("[patreon] tick:", e instanceof Error ? e.message : String(e))); }, 60_000);
  setInterval(() => { void loop.tick().catch((e) => console.error("[patreon] tick:", e instanceof Error ? e.message : String(e))); }, DRAIN_EVERY_MS);
}
