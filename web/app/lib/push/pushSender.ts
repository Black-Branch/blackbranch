// The notifications sender (the `push` module): turns the stream's go-live event and an admin's
// announcement into one notification per device that asked for that kind, and sends them.
//
//   golive        one per stream.go_live_events row (stream-api go-live.js, the event's one emitter),
//                 taken SETTLE_MS after the event (the platforms report the title just after it) and
//                 within ADOPT_WINDOW_MS of it, so a website restart still sends and nothing old ever
//                 does. Read from the event table itself: the announcements module may be off.
//   announcement  one per admin announcement (site.announcements kind 'manual') once it is POSTED in
//                 the room: an announcement that never posted never notifies, and an admin who presses
//                 again after a failure does not notify twice. A Test is never one.
//   report        one per new report (site.reports), to the devices of people who pass the mod gate
//                 when it is taken AND when it is sent — never to the reporter, never to a moderator
//                 it is about (the Reports list's own rule, modTargets.ts). No name, no reason.
//   dm, mention   one per Matrix notification per device, made by the push gateway
//                 (matrixGateway.ts) through takeMatrix; a room on that device's screen is skipped.
//
// The event and its deliveries are made in ONE statement keyed by the event's own id (the unique
// stream_id / announcement_id), so a re-read, a restart or a second web process cannot make a
// second. Deliveries are claimed by moving next_at past LEASE_MS (FOR UPDATE SKIP LOCKED), so two
// processes never send one at once. Delivery is at least once: a send whose answer was lost goes
// again after the lease — the Topic header lets the push service replace the copy it still holds,
// and the notification's tag replaces one already shown, so the person sees one.
// Each kind has a deadline (expires_at): a go-live notification is never sent more than
// GOLIVE_TTL_S after the event, nor after the stream ended. 404/410 from the push service = the
// browser dropped the subscription: it is deleted. Dependencies are injected; pushServer.ts wires them.

import type { GoLiveFacts } from "../announce/announceText.ts";
import { createHash } from "node:crypto";
import { encryptPayload, vapidAuthorization, topicFor, type VapidKeys } from "./webPush.ts";
import type { Transport, PushAnswer } from "./pushTarget.ts";
import { addressReason, type AddressTransport } from "./ntfyTarget.ts";
import { quietState, summaryPayload, type Quiet } from "./quietHours.ts";

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
export type PushKind = "golive" | "announcement" | "dm" | "mention" | "report";
type EventKind = PushKind | "summary";
/** The kinds a person can switch, in the card's order and words. */
export const PUSH_KINDS: readonly { id: PushKind; label: string }[] = [
  { id: "golive", label: "The stream went live" },
  { id: "announcement", label: "An announcement" },
  { id: "dm", label: "A direct message" },
  { id: "mention", label: "A mention in a room" },
  { id: "report", label: "A new report" },
];
/** The kinds that come from the person's Matrix homeserver (one pusher per device). */
export const MATRIX_KINDS: readonly PushKind[] = ["dm", "mention"];
/** The kinds a device takes when it is turned on: the ones that need nothing more. */
export const DEFAULT_KINDS: readonly PushKind[] = ["golive", "announcement"];
export type PushSettings = {
  on: boolean;
  keys: VapidKeys | null;
  /** RFC 8292's contact: the site's own https origin. */
  subject: string;
  site: string;
  /** The site's icon (a path on this site), shown beside the notification. */
  icon: string;
  /** The owner's switch for people's own push addresses (push.ownAddress); off = none are sent to. */
  ownAddress?: boolean;
};
export type Payload = { title: string; body: string; url: string; tag: string; icon?: string; room?: string };
export type PushSenderDeps = {
  query: Query;
  settings: () => PushSettings;
  facts: () => Promise<GoLiveFacts>;
  /** Is the stream live now? null = could not tell (the go-live notification keeps its deadline). */
  streamLive: () => Promise<boolean | null>;
  transport: Transport;
  /** The send to a person's own push address (ntfyTarget.ts); none = those deliveries wait. */
  addressTransport?: AddressTransport;
  /** Opens an address's sealed access token (tokenCrypto decToken in the product). */
  openToken?: (sealed: string | null) => string | null;
  /** The site accounts a platform identity is linked to (canonicalIdentity.ts linkedMatrixIds). */
  linked?: (canonical: string) => Promise<string[]>;
  /** The most one send may take before it counts as unanswered (and is tried again later): one
   *  stuck delivery must never hold up the rest of its round. */
  attemptMs?: number;
  now?: () => number;
  log?: Pick<Console, "log" | "warn">;
  /** Each device send's result on `push/web` (deliveries.ts, a busy path): a subscription the browser
   *  ended is refused; any other failure is unexplained. */
  record?: (path: string, outcome: "ok" | "refused" | "unexplained", d: { code?: string }) => unknown;
};

/** @test-only the database test moves its clock past it. */
export const ADOPT_WINDOW_MS = 10 * 60_000;
/** @test-only the database test moves its clock past it. */
export const SETTLE_MS = 15_000;
/** @test-only the database test moves its clock past it. */
export const LEASE_MS = 2 * 60_000;
export const RETRY_MS = [15_000, 60_000, 3 * 60_000, 5 * 60_000];
/** How long a go-live notification may still arrive after the stream went live.
 *  @test-only the database test holds the TTL header to it; adopt is its caller. */
export const GOLIVE_TTL_S = 15 * 60;
const ANNOUNCE_TTL_S = 60 * 60;
/** A report or a Matrix notification may still arrive this long after it was taken. */
const MATRIX_TTL_S = 60 * 60;
/** A Matrix notification's row (who wrote, where) is kept only while the homeserver may still call
 *  again for it: Synapse gives up on a notification after 24 h. */
const MATRIX_KEEP_MS = 25 * 3600_000;
/** A delivery not sent because it was not wanted (not a failure: the Doctor does not count it). */
export const SKIPPED = [
  "the room was on screen on this device", "no longer a moderator", "quiet hours", "summed up after quiet hours",
  "own addresses are switched off on this site", "held past the end of quiet hours for too long",
] as const;
/** The kinds held during quiet hours for the summary at their end; the others are dropped then. */
const HELD_KINDS: readonly string[] = ["dm", "mention", "report"];
/** A summary is made only for what was held at most this long ago (a site down all day sends none). */
const SUMMARY_WINDOW_MS = 12 * 3600_000;
/** An own address that refused this many notifications in a row is stopped (the card says so). */
const ADDRESS_STOP_AFTER = 3;
/** At most this many notifications per own address per ADDRESS_RATE_MS; past it they wait. */
const ADDRESS_RATE = 20;
const ADDRESS_RATE_MS = 10 * 60_000;
const BATCH = 50;
const CONCURRENCY = 8;
const KEEP_MS = 30 * 24 * 3600_000;
export const POLL_MS = 15_000;

const ATTEMPT_MS = 20_000;

/** The only failure words ever stored for a delivery or a device. */
const REASONS = {
  notAllowed: "the push address is not allowed",
  unreachable: "the push service could not be reached",
  late: "the push service did not answer in time",
  keys: "the device's keys could not be used",
} as const;
/** An answer → one of the fixed reasons (a status is a number the push service chose, nothing of ours). */
function failureReason(a: PushAnswer): string {
  if (a.status !== 0) return a.status === 429 || a.status >= 500 ? `the push service was busy (status ${a.status})` : `the push service refused it (status ${a.status})`;
  if ("final" in a && a.final) return REASONS.notAllowed;
  return "error" in a && a.error === REASONS.late ? REASONS.late : REASONS.unreachable;
}

/** The answer, or "did not answer in time" once `ms` pass — whatever the transport does. */
function withDeadline(p: Promise<PushAnswer>, ms: number): Promise<PushAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<PushAnswer>((resolve) => {
    timer = setTimeout(() => resolve({ status: 0, error: "the push service did not answer in time" }), ms);
    timer.unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A go-live notification: only what the site shows anyone (its name, the streamer, the title).
 *  @test-only exported for the unit test of its words; adopt is its caller. */
export function goLivePayload(f: GoLiveFacts, streamId: string, icon: string): Payload {
  const who = clip(f.streamer || f.site, 80);
  return { title: clip(f.site, 80), body: f.title ? `${who} is live: ${clip(f.title, 160)}` : `${who} is live`, url: "/", tag: `golive-${streamId}`, icon };
}

/** An announcement's notification: the words the admin posted (a written @room is not repeated).
 *  @test-only exported for the unit test of its words; adopt is its caller. */
export function announcementPayload(site: string, text: string, id: string, icon: string): Payload {
  const body = clip(text.replace(/^\s*@room\b[:,]?\s*/i, "").replace(/\s+/g, " ").trim(), 300);
  return { title: clip(site, 80), body: body || "A new announcement", url: "/", tag: `announcement-${id}`, icon };
}

/** A report's notification: never the reported words or anyone's name.
 *  @test-only exported for the unit test of its words; adopt is its caller. */
export function reportPayload(site: string, icon: string): Payload {
  return { title: clip(site, 80), body: "A new report", url: "/mod?place=reports", tag: "report", icon };
}

type QuietRow = { quiet_zone: string | null; quiet_start: number | null; quiet_end: number | null };
type Claimed = {
  event_id: string; subscription_id: string; tries: number; kind: EventKind; payload: Payload; expires_at: string;
  endpoint: string; p256dh: string; auth: string; server_key: string;
  room_id: string | null; viewing_rooms: string[] | null; viewing_until: string | null; matrix_id: string;
} & QuietRow;
type ClaimedAddress = {
  event_id: string; address_id: string; tries: number; kind: EventKind; payload: Payload; expires_at: string;
  url: string; token: string | null; fails: number; state: string; room_id: string | null; matrix_id: string;
  viewing_rooms: string[] | null; viewing_until: string | null;
} & QuietRow;
const quietOf = (r: QuietRow): Quiet | null =>
  r.quiet_zone && r.quiet_start !== null && r.quiet_end !== null ? { zone: r.quiet_zone, start: Number(r.quiet_start), end: Number(r.quiet_end) } : null;

/** The mod gate (modRole.ts MOD_GATE_SQL + passesModGate) for account `u`, in SQL. */
const MOD_GATE = `(u.is_admin IS TRUE OR (u.is_mod IS TRUE AND NOT EXISTS (SELECT 1 FROM site.bans b
                    WHERE b.matrix_id = u.matrix_id AND (b.expires_at IS NULL OR b.expires_at > NOW()))))`;

/** What is held for this person's quiet hours is due now: the summary goes at the next tick (their
 *  quiet hours changed or were switched off). */
export async function releaseHeld(query: Query, matrixId: string, nowMs: number): Promise<void> {
  const at = new Date(nowMs);
  await query(`UPDATE site.push_deliveries d SET held_until = $2 FROM site.push_subscriptions s
                WHERE s.id = d.subscription_id AND s.matrix_id = $1 AND d.status = 'held' AND d.held_until > $2`, [matrixId, at]);
  await query(`UPDATE site.push_address_deliveries d SET held_until = $2 FROM site.push_addresses a
                WHERE a.id = d.address_id AND a.matrix_id = $1 AND d.status = 'held' AND d.held_until > $2`, [matrixId, at]);
}

/** One Matrix notification for one device (a browser) or one of the person's own addresses. */
export type MatrixTake = { subscriptionId?: string; addressId?: string; kind: "dm" | "mention"; eventId: string; roomId: string; payload: Payload };

export function createPushSender(deps: PushSenderDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  const at = (ms = 0) => new Date(now() + ms);
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  let lastPrune = 0;

  /** The events to send, each with its deliveries to the devices that take that kind. → events made. */
  async function adopt(s: PushSettings): Promise<number> {
    const key = s.keys!.publicKey;
    const own = !!s.ownAddress;
    let made = 0;
    const take = async (sql: string, params: unknown[], what: string) => {
      const r = await deps.query(sql, params);
      const n = Number(r.rows[0]?.devices ?? 0);
      if (r.rows[0]?.made) { made++; log.log(`[push] ${what}: ${n} device${n === 1 ? "" : "s"}`); }
    };
    const live = await deps.query(
      `SELECT e.stream_id, e.at FROM stream.go_live_events e
        WHERE e.at > $1 AND e.at <= $2 AND NOT EXISTS (SELECT 1 FROM site.push_events p WHERE p.stream_id = e.stream_id)
        ORDER BY e.at`, [at(-ADOPT_WINDOW_MS), at(-SETTLE_MS)]);
    let facts: GoLiveFacts | null = null;
    for (const e of live.rows) {
      facts ??= await deps.facts();
      const expires = new Date(new Date(e.at as string).getTime() + GOLIVE_TTL_S * 1000);
      await take(EVENT_SQL("stream_id"), ["golive", e.stream_id, JSON.stringify(goLivePayload(facts, String(e.stream_id), s.icon)), at(), expires, key, own],
        `stream ${String(e.stream_id)} went live`);
    }
    const ann = await deps.query(
      `SELECT a.id, a.body, a.done_at FROM site.announcements a
        WHERE a.kind = 'manual' AND a.status = 'sent' AND a.done_at > $1
          AND NOT EXISTS (SELECT 1 FROM site.push_events p WHERE p.announcement_id = a.id)
        ORDER BY a.done_at`, [at(-ADOPT_WINDOW_MS)]);
    for (const a of ann.rows) {
      const expires = new Date(new Date(a.done_at as string).getTime() + ANNOUNCE_TTL_S * 1000);
      await take(EVENT_SQL("announcement_id"), ["announcement", a.id, JSON.stringify(announcementPayload(s.site, String(a.body ?? ""), String(a.id), s.icon)), at(), expires, key, own],
        `announcement ${String(a.id)}`);
    }
    const reports = await deps.query(
      `SELECT r.id, r.created_at, r.reporter_id, r.reported_id, r.reported_canonical_id FROM site.reports r
        WHERE r.status = 'pending' AND r.created_at > $1
          AND NOT EXISTS (SELECT 1 FROM site.push_events p WHERE p.report_id = r.id)
        ORDER BY r.created_at`, [at(-ADOPT_WINDOW_MS)]);
    for (const r of reports.rows) {
      // Who it is about: a moderator who is not an admin never hears of a report about themselves.
      const about = new Set<string>();
      if (typeof r.reported_id === "string") about.add(r.reported_id);
      if (typeof r.reported_canonical_id === "string" && r.reported_canonical_id) {
        if (!deps.linked) continue;
        for (const m of await deps.linked(r.reported_canonical_id)) about.add(m);
      }
      const expires = new Date(new Date(r.created_at as string).getTime() + MATRIX_TTL_S * 1000);
      await take(REPORT_SQL, [r.id, JSON.stringify(reportPayload(s.site, s.icon)), at(), expires, key, String(r.reporter_id ?? ""), [...about], own],
        `report ${String(r.id)}`);
    }
    return made;
  }

  /** Claim up to BATCH due deliveries → each with its event and device. */
  async function claim(): Promise<Claimed[]> {
    const { rows } = await deps.query(
      `UPDATE site.push_deliveries d SET next_at = $2
         FROM (SELECT event_id, subscription_id FROM site.push_deliveries
                WHERE status = 'pending' AND next_at <= $1 ORDER BY next_at LIMIT $3 FOR UPDATE SKIP LOCKED) c,
              site.push_events e, site.push_subscriptions s LEFT JOIN site.push_person p ON p.matrix_id = s.matrix_id
        WHERE d.event_id = c.event_id AND d.subscription_id = c.subscription_id AND e.id = d.event_id AND s.id = d.subscription_id
        RETURNING d.event_id, d.subscription_id, d.tries, e.kind, e.payload, e.expires_at, e.room_id,
                  s.endpoint, s.p256dh, s.auth, s.server_key, s.viewing_rooms, s.viewing_until, s.matrix_id,
                  p.quiet_zone, p.quiet_start, p.quiet_end`,
      [at(), at(LEASE_MS), BATCH]);
    return rows.map((r) => ({ ...r, event_id: String(r.event_id), subscription_id: String(r.subscription_id), tries: Number(r.tries) || 0 }) as Claimed);
  }

  async function finish(c: Claimed, status: "sent" | "failed" | "expired" | "pending", tries: number, error: string | null, nextAt: Date | null) {
    await deps.query(
      `UPDATE site.push_deliveries SET status = $3, tries = $4, last_error = $5, next_at = $6, held_until = NULL,
              done_at = CASE WHEN $3 = 'pending' THEN NULL ELSE $7::timestamptz END
        WHERE event_id = $1 AND subscription_id = $2`,
      [c.event_id, c.subscription_id, status, tries, error ? error.slice(0, 300) : null, nextAt, at()]);
  }

  /** Quiet hours, judged now in the person's zone: null = send, "drop", or hold until the end.
   *  The summary itself is never held. */
  function quietGate(c: { kind: EventKind } & QuietRow): null | "drop" | { until: number } {
    if (c.kind === "summary") return null;
    const q = quietState(now(), quietOf(c));
    if (!q.quiet) return null;
    return HELD_KINDS.includes(c.kind) ? { until: q.endsAt } : "drop";
  }

  /** One try at one claimed delivery. */
  async function attempt(c: Claimed, s: PushSettings, live: () => Promise<boolean | null>): Promise<void> {
    const tries = c.tries + 1;
    const expires = new Date(c.expires_at).getTime();
    if (now() >= expires) return finish(c, "expired", c.tries, `not sent in time${c.tries ? ` after ${c.tries} tries` : ""}`, null);
    if (c.kind === "golive" && (await live()) === false) return finish(c, "expired", c.tries, "the stream ended before it could be sent", null);
    if (!s.keys || c.server_key !== s.keys.publicKey) return finish(c, "expired", c.tries, "the site's push key changed", null);
    if (c.room_id && c.viewing_rooms?.includes(c.room_id) && c.viewing_until && new Date(c.viewing_until).getTime() > now()) {
      return finish(c, "expired", c.tries, SKIPPED[0], null);
    }
    if (c.kind === "report") {
      // The mod gate again at send time: a moderator removed or banned since it was taken gets nothing.
      const g = await deps.query(`SELECT ${MOD_GATE} AS ok FROM site.users u WHERE u.matrix_id = $1`, [c.matrix_id]);
      if (g.rows[0]?.ok !== true) return finish(c, "expired", c.tries, SKIPPED[1], null);
    }
    const q = quietGate(c);
    if (q === "drop") return finish(c, "expired", c.tries, SKIPPED[2], null);
    if (q) {
      await deps.query(`UPDATE site.push_deliveries SET status = 'held', held_until = $3, next_at = NULL WHERE event_id = $1 AND subscription_id = $2`,
        [c.event_id, c.subscription_id, new Date(q.until)]);
      return;
    }
    let body: Buffer;
    try {
      body = encryptPayload(Buffer.from(JSON.stringify(c.payload)), c.p256dh, c.auth);
    } catch (e) {
      log.warn(`[push] a device's keys could not be used: ${e instanceof Error ? e.message : String(e)}`);
      return finish(c, "failed", tries, REASONS.keys, null);
    }
    const answer: PushAnswer = await withDeadline(deps.transport({
      endpoint: c.endpoint,
      body,
      headers: {
        TTL: String(Math.max(0, Math.floor((expires - now()) / 1000))),
        Urgency: c.kind === "golive" ? "high" : "normal",
        Topic: topicFor(c.payload.tag),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Authorization: vapidAuthorization(c.endpoint, s.keys, s.subject, now()),
      },
    }), deps.attemptMs ?? ATTEMPT_MS).catch((e: unknown) => ({ status: 0 as const, error: e instanceof Error ? e.message : "the send failed" }));
    const code = answer.status;
    void deps.record?.("push/web", code >= 200 && code < 300 ? "ok" : code === 404 || code === 410 ? "refused" : "unexplained",
      code >= 200 && code < 300 ? {} : { code: code === 0 ? "no_answer" : `http_${code}` });
    if (code >= 200 && code < 300) {
      await finish(c, "sent", tries, null, null);
      await deps.query(`UPDATE site.push_subscriptions SET last_success_at = $2, last_error = NULL WHERE id = $1`, [c.subscription_id, at()]);
      return;
    }
    if (code === 404 || code === 410) {
      // The browser ended this subscription; its deliveries go with it.
      await deps.query(`DELETE FROM site.push_subscriptions WHERE id = $1`, [c.subscription_id]);
      log.log(`[push] a device's subscription ended at its push service (${code}); removed`);
      return;
    }
    const transient = code === 0 ? !("final" in answer && answer.final) : code === 429 || code >= 500;
    // Stored (and shown to the person and the Doctor): one of a few fixed reasons. The detail —
    // what a name resolved to, the resolver's words — goes to the server log only.
    const reason = failureReason(answer);
    const wait = Math.max(RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)]!, "retryAfter" in answer && answer.retryAfter ? Math.min(answer.retryAfter, 600) * 1000 : 0);
    const again = transient && tries <= RETRY_MS.length && now() + wait < expires;
    await finish(c, again ? "pending" : "failed", tries, reason, again ? at(wait) : null);
    await deps.query(`UPDATE site.push_subscriptions SET last_failure_at = $2, last_error = $3 WHERE id = $1`, [c.subscription_id, at(), reason]);
    if (!again) log.warn(`[push] a ${c.kind} notification was not delivered: ${"error" in answer ? answer.error : `the push service answered ${code}`}`);
  }

  /** Up to BATCH due deliveries to people's own addresses → each with its event and address. */
  async function claimAddresses(): Promise<ClaimedAddress[]> {
    const { rows } = await deps.query(
      `UPDATE site.push_address_deliveries d SET next_at = $2
         FROM (SELECT event_id, address_id FROM site.push_address_deliveries
                WHERE status = 'pending' AND next_at <= $1 ORDER BY next_at LIMIT $3 FOR UPDATE SKIP LOCKED) c,
              site.push_events e, site.push_addresses a LEFT JOIN site.push_person p ON p.matrix_id = a.matrix_id
        WHERE d.event_id = c.event_id AND d.address_id = c.address_id AND e.id = d.event_id AND a.id = d.address_id
        RETURNING d.event_id, d.address_id, d.tries, e.kind, e.payload, e.expires_at, e.room_id,
                  a.url, a.token, a.fails, a.state, a.matrix_id, p.quiet_zone, p.quiet_start, p.quiet_end, p.viewing_rooms, p.viewing_until`,
      [at(), at(LEASE_MS), BATCH]);
    return rows.map((r) => ({ ...r, event_id: String(r.event_id), address_id: String(r.address_id), tries: Number(r.tries) || 0, fails: Number(r.fails) || 0 }) as ClaimedAddress);
  }

  async function finishAddress(c: ClaimedAddress, status: "sent" | "failed" | "expired" | "pending", tries: number, error: string | null, nextAt: Date | null) {
    await deps.query(
      `UPDATE site.push_address_deliveries SET status = $3, tries = $4, last_error = $5, next_at = $6, held_until = NULL,
              done_at = CASE WHEN $3 = 'pending' THEN NULL ELSE $7::timestamptz END
        WHERE event_id = $1 AND address_id = $2`,
      [c.event_id, c.address_id, status, tries, error ? error.slice(0, 300) : null, nextAt, at()]);
  }

  /** Sends to each own address in the last ADDRESS_RATE_MS (this process). */
  const sentTo = new Map<string, number[]>();

  /** One try at one delivery to a person's own address: the same gates as a browser's, then
   *  ntfy's own request. Refusals count; ADDRESS_STOP_AFTER in a row stop the address. */
  async function attemptAddress(c: ClaimedAddress, s: PushSettings, live: () => Promise<boolean | null>): Promise<void> {
    const tries = c.tries + 1;
    const expires = new Date(c.expires_at).getTime();
    if (now() >= expires) return finishAddress(c, "expired", c.tries, `not sent in time${c.tries ? ` after ${c.tries} tries` : ""}`, null);
    if (!s.ownAddress) return finishAddress(c, "expired", c.tries, SKIPPED[4], null);
    if (c.state !== "on") return finishAddress(c, "expired", c.tries, "the address is stopped", null);
    if (c.kind === "golive" && (await live()) === false) return finishAddress(c, "expired", c.tries, "the stream ended before it could be sent", null);
    if (c.room_id && c.viewing_rooms?.includes(c.room_id) && c.viewing_until && new Date(c.viewing_until).getTime() > now()) {
      return finishAddress(c, "expired", c.tries, SKIPPED[0], null);
    }
    if (c.kind === "report") {
      const g = await deps.query(`SELECT ${MOD_GATE} AS ok FROM site.users u WHERE u.matrix_id = $1`, [c.matrix_id]);
      if (g.rows[0]?.ok !== true) return finishAddress(c, "expired", c.tries, SKIPPED[1], null);
    }
    const q = quietGate(c);
    if (q === "drop") return finishAddress(c, "expired", c.tries, SKIPPED[2], null);
    if (q) {
      await deps.query(`UPDATE site.push_address_deliveries SET status = 'held', held_until = $3, next_at = NULL WHERE event_id = $1 AND address_id = $2`,
        [c.event_id, c.address_id, new Date(q.until)]);
      return;
    }
    const recent = (sentTo.get(c.address_id) ?? []).filter((t) => t > now() - ADDRESS_RATE_MS);
    if (recent.length >= ADDRESS_RATE) return finishAddress(c, "pending", c.tries, null, at(60_000));
    if (!deps.addressTransport) return finishAddress(c, "expired", c.tries, "the address could not be reached", null);
    recent.push(now());
    if (sentTo.size > 10_000) sentTo.clear();
    sentTo.set(c.address_id, recent);
    const answer: PushAnswer = await withDeadline(deps.addressTransport({
      url: c.url, token: c.token ? (deps.openToken?.(c.token) ?? null) : null, payload: c.payload, origin: s.subject, urgent: c.kind === "golive",
    }), deps.attemptMs ?? ATTEMPT_MS).catch((e: unknown) => ({ status: 0 as const, error: e instanceof Error ? e.message : "the send failed" }));
    const code = answer.status;
    if (code >= 200 && code < 300) {
      await finishAddress(c, "sent", tries, null, null);
      await deps.query(`UPDATE site.push_addresses SET last_success_at = $2, last_error = NULL, fails = 0 WHERE id = $1`, [c.address_id, at()]);
      return;
    }
    const reason = addressReason(answer);
    const transient = code === 0 ? !("final" in answer && answer.final) : code === 429 || code >= 500;
    if (transient) {
      const wait = Math.max(RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)]!, "retryAfter" in answer && answer.retryAfter ? Math.min(answer.retryAfter, 600) * 1000 : 0);
      const again = tries <= RETRY_MS.length && now() + wait < expires;
      await finishAddress(c, again ? "pending" : "failed", tries, reason, again ? at(wait) : null);
      await deps.query(`UPDATE site.push_addresses SET last_failure_at = $2, last_error = $3 WHERE id = $1`, [c.address_id, at(), reason]);
      return;
    }
    // Refused (a status the server chose, a redirect, an address the rule refuses): it counts.
    await finishAddress(c, "failed", tries, reason, null);
    const r = await deps.query(
      `UPDATE site.push_addresses SET last_failure_at = $2, last_error = $3, fails = fails + 1,
              state = CASE WHEN fails + 1 >= $4 THEN 'stopped' ELSE state END
        WHERE id = $1 RETURNING state`, [c.address_id, at(), reason, ADDRESS_STOP_AFTER]);
    if (r.rows[0]?.state === "stopped") log.warn(`[push] an own address was stopped after ${ADDRESS_STOP_AFTER} refusals: ${"error" in answer ? answer.error : `status ${code}`}`);
  }

  /** The end of quiet hours: ONE summary per person for what was held, to every device and address
   *  of theirs that takes a held kind. One statement per person claims the held rows (SKIP LOCKED)
   *  and makes the event under a key unique to that window, so a restart or a second process makes
   *  nothing more. */
  async function summarise(s: PushSettings) {
    const due = await deps.query(SUMMARY_DUE_SQL, [at(), at(-SUMMARY_WINDOW_MS)]);
    for (const p of due.rows) {
      const who = String(p.matrix_id);
      const until = new Date(p.until as string);
      const c = (await deps.query(SUMMARY_COUNT_SQL, [who, until])).rows[0] ?? {};
      const messages = Number(c.messages ?? 0), reports = Number(c.reports ?? 0);
      const payload = summaryPayload({ messages: messages || (reports ? 0 : 1), reports }, s.site, s.icon);
      const key = `quiet:${createHash("sha256").update(who).digest("base64url").slice(0, 22)}:${until.getTime()}`;
      const r = await deps.query(SUMMARY_SQL, [who, until, key, JSON.stringify(payload), at(), at(MATRIX_TTL_S * 1000), s.keys!.publicKey, !!s.ownAddress, SKIPPED[3]]);
      if (r.rows[0]?.made) log.log(`[push] quiet hours ended: one summary to ${Number(r.rows[0].devices)} device(s)`);
    }
  }

  /** Old events go after KEEP_MS; devices turned on under a key the site no longer has can never
   *  receive again (their card asks to be turned on again). */
  async function prune(s: PushSettings) {
    if (now() - lastPrune < 3600_000) return;
    lastPrune = now();
    await deps.query(`DELETE FROM site.push_events WHERE created_at < $1`, [at(-KEEP_MS)]);
    await deps.query(`DELETE FROM site.push_events WHERE source_key IS NOT NULL AND created_at < $1`, [at(-MATRIX_KEEP_MS)]);
    for (const t of ["push_deliveries", "push_address_deliveries"]) {
      await deps.query(`UPDATE site.${t} SET status = 'expired', held_until = NULL, last_error = $2, done_at = $1 WHERE status = 'held' AND held_until <= $3`,
        [at(), SKIPPED[5], at(-SUMMARY_WINDOW_MS)]);
    }
    const r = await deps.query(`DELETE FROM site.push_subscriptions WHERE server_key <> $1`, [s.keys!.publicKey]);
    if (r.rowCount) log.log(`[push] ${r.rowCount} device(s) turned on under an older push key removed`);
  }

  /** The poll: take new events, then send every due delivery. Does nothing while off or keyless. */
  function tick(): Promise<void> {
    return exclusive(async () => {
      const s = deps.settings();
      if (!s.on || !s.keys) return;
      await adopt(s);
      await summarise(s);
      await prune(s);
      // One answer per tick to "is the stream still live?", asked only if a go-live is due.
      let liveAnswer: Promise<boolean | null> | null = null;
      const live = () => (liveAnswer ??= deps.streamLive().catch(() => null));
      for (let round = 0; round < 20; round++) {
        const devicesDue = await claim();
        const addressesDue = await claimAddresses();
        const jobs: (() => Promise<void>)[] = [
          ...devicesDue.map((c) => () => attempt(c, s, live)),
          ...addressesDue.map((c) => () => attemptAddress(c, s, live)),
        ];
        if (!jobs.length) break;
        let i = 0;
        const worker = async () => { while (i < jobs.length) await jobs[i++]!(); };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
        if (devicesDue.length < BATCH && addressesDue.length < BATCH) break;
      }
    });
  }

  /** A Matrix notification for one device (the push gateway): its event and delivery in ONE
   *  statement keyed by (device, Matrix event), so the homeserver calling twice makes one. Only a
   *  device that still takes that kind under the current key gets one. → whether this call made it. */
  async function takeMatrix(m: MatrixTake): Promise<boolean> {
    const s = deps.settings();
    if (!s.on || !s.keys) return false;
    if (m.addressId) {
      const a = await deps.query(MATRIX_ADDRESS_SQL, [m.kind, `mxa:${m.addressId}:${m.eventId}`, m.roomId, JSON.stringify(m.payload), at(), at(MATRIX_TTL_S * 1000), m.addressId, !!s.ownAddress]);
      return a.rows[0]?.made === true;
    }
    const r = await deps.query(MATRIX_SQL, [m.kind, `mx:${m.subscriptionId}:${m.eventId}`, m.roomId, JSON.stringify(m.payload), at(), at(MATRIX_TTL_S * 1000), m.subscriptionId, s.keys.publicKey]);
    return r.rows[0]?.made === true;
  }

  /** A tick soon (the gateway made a notification): coalesced, and in the one chain like every tick. */
  let kicked = false;
  function kick() {
    if (kicked) return;
    kicked = true;
    const t = setTimeout(() => { kicked = false; tick().catch((e: unknown) => log.warn(`[push] ${e instanceof Error ? e.message : String(e)}`)); }, 50);
    t.unref?.();
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  function start() {
    if (timer) return;
    const run = () => { tick().catch((e: unknown) => log.warn(`[push] ${e instanceof Error ? e.message : String(e)}`)); };
    timer = setInterval(run, POLL_MS);
    timer.unref?.();
    run();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { tick, start, stop, takeMatrix, kick };
}

/** A report and its deliveries: devices that take reports, of accounts that pass the mod gate, never
 *  the reporter, never a moderator (not an admin) the report is about.
 *  $1 report id · $2 payload · $3 now · $4 expires · $5 public key · $6 reporter · $7 who it is about. */
const REPORT_SQL = `
  WITH ev AS (
    INSERT INTO site.push_events (kind, report_id, payload, created_at, expires_at) VALUES ('report', $1, $2::jsonb, $3, $4)
    ON CONFLICT (report_id) DO NOTHING RETURNING id
  ), d AS (
    INSERT INTO site.push_deliveries (event_id, subscription_id, status, next_at)
    SELECT ev.id, s.id, 'pending', $3 FROM ev, site.push_subscriptions s JOIN site.users u ON u.matrix_id = s.matrix_id
     WHERE 'report' = ANY(s.kinds) AND s.server_key = $5 AND s.matrix_id <> $6 AND ${MOD_GATE}
       AND (u.is_admin IS TRUE OR NOT (s.matrix_id = ANY($7::text[])))
    RETURNING 1
  ), da AS (
    INSERT INTO site.push_address_deliveries (event_id, address_id, status, next_at)
    SELECT ev.id, a.id, 'pending', $3 FROM ev, site.push_addresses a JOIN site.users u ON u.matrix_id = a.matrix_id
     WHERE $8 AND a.state = 'on' AND 'report' = ANY(a.kinds) AND a.matrix_id <> $6 AND ${MOD_GATE}
       AND (u.is_admin IS TRUE OR NOT (a.matrix_id = ANY($7::text[])))
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM ev) AS made, ((SELECT count(*) FROM d) + (SELECT count(*) FROM da))::int AS devices`;

/** One Matrix notification for one device that still takes that kind.
 *  $1 kind · $2 source key · $3 room · $4 payload · $5 now · $6 expires · $7 device · $8 public key. */
const MATRIX_SQL = `
  WITH ev AS (
    INSERT INTO site.push_events (kind, source_key, room_id, payload, created_at, expires_at)
    SELECT $1, $2, $3, $4::jsonb, $5, $6 FROM site.push_subscriptions s
     WHERE s.id = $7 AND $1 = ANY(s.kinds) AND s.server_key = $8
    ON CONFLICT (source_key) DO NOTHING RETURNING id
  ), d AS (
    INSERT INTO site.push_deliveries (event_id, subscription_id, status, next_at)
    SELECT ev.id, $7, 'pending', $5 FROM ev RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM d) AS made`;

/** One Matrix notification for one own address that still takes that kind.
 *  $1 kind · $2 source key · $3 room · $4 payload · $5 now · $6 expires · $7 address · $8 own addresses on. */
const MATRIX_ADDRESS_SQL = `
  WITH ev AS (
    INSERT INTO site.push_events (kind, source_key, room_id, payload, created_at, expires_at)
    SELECT $1, $2, $3, $4::jsonb, $5, $6 FROM site.push_addresses a
     WHERE a.id = $7 AND $8 AND a.state = 'on' AND $1 = ANY(a.kinds)
    ON CONFLICT (source_key) DO NOTHING RETURNING id
  ), d AS (
    INSERT INTO site.push_address_deliveries (event_id, address_id, status, next_at)
    SELECT ev.id, $7, 'pending', $5 FROM ev RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM d) AS made`;

/** The people whose held deliveries are due a summary, and the latest end among them.
 *  $1 now · $2 the oldest end still summarised. */
const SUMMARY_DUE_SQL = `
  SELECT matrix_id, max(held_until) AS until FROM (
    SELECT s.matrix_id, d.held_until FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id
     WHERE d.status = 'held' AND d.held_until <= $1 AND d.held_until > $2
    UNION ALL
    SELECT a.matrix_id, d.held_until FROM site.push_address_deliveries d JOIN site.push_addresses a ON a.id = d.address_id
     WHERE d.status = 'held' AND d.held_until <= $1 AND d.held_until > $2
  ) h GROUP BY matrix_id ORDER BY matrix_id LIMIT 50`;

/** What one person's held deliveries were: messages counted once across their devices.
 *  $1 person · $2 the end. */
const SUMMARY_COUNT_SQL = `
  SELECT count(DISTINCT regexp_replace(e.source_key, '^mxa?:[0-9]+:', '')) FILTER (WHERE e.kind IN ('dm', 'mention'))::int AS messages,
         count(DISTINCT e.report_id) FILTER (WHERE e.kind = 'report')::int AS reports
    FROM site.push_events e
   WHERE e.id IN (SELECT d.event_id FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id
                   WHERE s.matrix_id = $1 AND d.status = 'held' AND d.held_until <= $2
                  UNION
                  SELECT d.event_id FROM site.push_address_deliveries d JOIN site.push_addresses a ON a.id = d.address_id
                   WHERE a.matrix_id = $1 AND d.status = 'held' AND d.held_until <= $2)`;

/** One person's summary: claims their held rows, makes the one event (only if it claimed any; the
 *  key is unique per window), its deliveries, and marks the held rows summed up — one statement.
 *  $1 person · $2 the end · $3 key · $4 payload · $5 now · $6 expires · $7 public key · $8 own addresses on · $9 reason. */
const SUMMARY_SQL = `
  WITH hs AS (
    SELECT d.event_id, d.subscription_id FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id
     WHERE s.matrix_id = $1 AND d.status = 'held' AND d.held_until <= $2 FOR UPDATE OF d SKIP LOCKED
  ), ha AS (
    SELECT d.event_id, d.address_id FROM site.push_address_deliveries d JOIN site.push_addresses a ON a.id = d.address_id
     WHERE a.matrix_id = $1 AND d.status = 'held' AND d.held_until <= $2 FOR UPDATE OF d SKIP LOCKED
  ), ev AS (
    INSERT INTO site.push_events (kind, source_key, payload, created_at, expires_at)
    SELECT 'summary', $3, $4::jsonb, $5, $6 WHERE EXISTS (SELECT 1 FROM hs) OR EXISTS (SELECT 1 FROM ha)
    ON CONFLICT (source_key) DO NOTHING RETURNING id
  ), d1 AS (
    INSERT INTO site.push_deliveries (event_id, subscription_id, status, next_at)
    SELECT ev.id, s.id, 'pending', $5 FROM ev, site.push_subscriptions s
     WHERE s.matrix_id = $1 AND s.server_key = $7 AND s.kinds && ARRAY['dm', 'mention', 'report']::text[]
    RETURNING 1
  ), d2 AS (
    INSERT INTO site.push_address_deliveries (event_id, address_id, status, next_at)
    SELECT ev.id, a.id, 'pending', $5 FROM ev, site.push_addresses a
     WHERE a.matrix_id = $1 AND $8 AND a.state = 'on' AND a.kinds && ARRAY['dm', 'mention', 'report']::text[]
    RETURNING 1
  ), u1 AS (
    UPDATE site.push_deliveries d SET status = 'expired', held_until = NULL, last_error = $9, done_at = $5
      FROM hs WHERE d.event_id = hs.event_id AND d.subscription_id = hs.subscription_id RETURNING 1
  ), u2 AS (
    UPDATE site.push_address_deliveries d SET status = 'expired', held_until = NULL, last_error = $9, done_at = $5
      FROM ha WHERE d.event_id = ha.event_id AND d.address_id = ha.address_id RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM ev) AS made, ((SELECT count(*) FROM d1) + (SELECT count(*) FROM d2))::int AS devices,
         ((SELECT count(*) FROM u1) + (SELECT count(*) FROM u2))::int AS summed`;

/** The event and its deliveries in one statement; `made` says whether this call made the event.
 *  $1 kind · $2 source id · $3 payload · $4 now · $5 expires · $6 the site's public key · $7 own addresses on. */
const EVENT_SQL = (col: "stream_id" | "announcement_id") => `
  WITH ev AS (
    INSERT INTO site.push_events (kind, ${col}, payload, created_at, expires_at) VALUES ($1, $2, $3::jsonb, $4, $5)
    ON CONFLICT (${col}) DO NOTHING RETURNING id
  ), d AS (
    INSERT INTO site.push_deliveries (event_id, subscription_id, status, next_at)
    SELECT ev.id, s.id, 'pending', $4 FROM ev, site.push_subscriptions s WHERE $1 = ANY(s.kinds) AND s.server_key = $6
    RETURNING 1
  ), da AS (
    INSERT INTO site.push_address_deliveries (event_id, address_id, status, next_at)
    SELECT ev.id, a.id, 'pending', $4 FROM ev, site.push_addresses a WHERE $7 AND a.state = 'on' AND $1 = ANY(a.kinds)
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM ev) AS made, ((SELECT count(*) FROM d) + (SELECT count(*) FROM da))::int AS devices`;
