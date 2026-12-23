// The announcer: posts in the announcements room as the account it posts as — the owner's own, or a
// separate one (the `announce` module; announceMe.ts says which). Three kinds of post, one queue (site.announcements, v181):
//   golive  — one per stream.go_live_events row (stream-api go-live.js is the event's one emitter);
//             adopted within ADOPT_WINDOW_MS of the event, so a website restart, or the module
//             switched on a few minutes into a stream, still posts — and nothing older ever does.
//   manual  — an admin's announcement; one per request_key (one press), so a repeated send of the
//             same press is the same post.
//   test    — the Test button: marked as a test, never a ping, one try.
// Every post is attempted under a lease (the row's next_at moved past LEASE_MS before the send), so
// two ticks or two processes never send one row at once. Its transaction id is the row's id: a
// retry after a send whose answer was lost is the same event to the homeserver, never a second one.
// The body is stored at the first try that may post (made with its credential, announceAuth.ts), so every retry posts the same words.
// A go-live post is retried while the stream is live and for at most GOLIVE_MAX_AGE_MS; a stream
// that ended first drops it ("is live" would be false by then).
// Dependencies are injected; announceServer.ts wires the real ones.

import { announcementContent, testText, MAX_MANUAL, type AnnouncementContent } from "./announceText.ts";
import type { PostRow } from "./announceMe.ts";
import { SKIPPED_SWITCHED_OFF } from "./postOutcome.ts";

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
export type AnnounceSettings = {
  /** The module is switched on. */
  on: boolean;
  roomId: string | null;
  template: string | null;
  onGoLive: boolean;
  ping: boolean;
};
/** The token a post goes out with (announceAuth.ts authorize), or why there is none; `text`: a
 *  go-live post's words when they were asked for (made from the same snapshot as the token). */
export type PostCredential = { ok: true; token: string; text?: string } | { ok: false; error: string; final?: boolean };
export type SendResult = { ok: true; eventId: string } | { ok: false; error: string; final?: boolean };
export type AnnouncerDeps = {
  query: Query;
  settings: () => AnnounceSettings;
  /** Asked at every try: the account may have changed, its admin been removed, its token ended.
   *  `compose`: a go-live post with no words yet — the answer carries them (`text`), made on the
   *  same snapshot the token was decided on, so the words are those checked for that account. */
  credential: (row: PostRow, compose: boolean) => Promise<PostCredential>;
  /** Is the stream live now? null = could not tell (the go-live post keeps trying). */
  streamLive: () => Promise<boolean | null>;
  send: (roomId: string, txnId: string, content: AnnouncementContent, token: string) => Promise<SendResult>;
  now?: () => number;
  log?: Pick<Console, "log" | "warn">;
  /** A go-live post's final result on `golive/matrix` (deliveries.ts): sent, or given up after its own
   *  retries (one alarms). A post the stream outran or the owner switched off is not a result. */
  record?: (path: string, outcome: "ok" | "unexplained", d: { code?: string; noRetry?: boolean }) => unknown;
};
export type AnnouncementView = {
  id: string; kind: "golive" | "manual" | "test"; status: "pending" | "sent" | "failed" | "skipped" | "dropped";
  ping: boolean; tries: number; error: string | null; text: string | null;
  at: string; doneAt: string | null; nextAt: string | null;
};

/** @test-only the database test moves its clock past it. */
export const ADOPT_WINDOW_MS = 10 * 60_000;
/** The first try waits this long after the event: the poller reports the platforms just after it. */
export const SETTLE_MS = 15_000;
/** @test-only the database test moves its clock past it. */
export const LEASE_MS = 2 * 60_000;
export const RETRY_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000];
const GOLIVE_MAX_AGE_MS = 2 * 60 * 60_000;
const MANUAL_MAX_AGE_MS = 30 * 60_000;
export const POLL_MS = 15_000;
const KEY = /^[A-Za-z0-9_-]{8,64}$/;

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
function view(r: Record<string, unknown>): AnnouncementView {
  return {
    id: String(r.id), kind: r.kind as AnnouncementView["kind"], status: r.status as AnnouncementView["status"],
    ping: r.ping === true, tries: Number(r.tries) || 0, error: (r.last_error as string | null) ?? null,
    text: typeof r.body === "string" ? r.body : null,
    at: iso(r.created_at) ?? "", doneAt: iso(r.done_at), nextAt: iso(r.next_at),
  };
}

export function createAnnouncer(deps: AnnouncerDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  const at = (ms = 0) => new Date(now() + ms);
  // The push gateway's question "is this event our post?" (announceServer isAnnouncementPost): a
  // room while a send into it is in flight here, and the event ids sends returned (kept a while,
  // since the homeserver can call before the answer is stored). Never "a row is waiting".
  const sending = new Map<string, number>();
  const sentIds = new Map<string, number>();
  const SENT_KEEP_MS = 10 * 60_000;
  // One attempt at a time in this process; the lease keeps any other process off the same row.
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  /** Turn new go-live events into posts (or a skipped row saying why not). */
  async function adopt(): Promise<number> {
    const s = deps.settings();
    const { rows } = await deps.query(
      `SELECT e.stream_id, e.at FROM stream.go_live_events e
        WHERE e.at > $1 AND NOT EXISTS (SELECT 1 FROM site.announcements a WHERE a.stream_id = e.stream_id)
        ORDER BY e.at`, [at(-ADOPT_WINDOW_MS)]);
    let n = 0;
    for (const e of rows) {
      const why = !s.onGoLive ? SKIPPED_SWITCHED_OFF : !s.roomId ? "no room is chosen" : null;
      const first = new Date(Math.max(now(), new Date(e.at as string).getTime() + SETTLE_MS));
      const r = await deps.query(
        `INSERT INTO site.announcements (kind, stream_id, room_id, ping, status, last_error, next_at, created_at, done_at)
         VALUES ('golive', $1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (stream_id) DO NOTHING`,
        [e.stream_id, s.roomId, s.ping, why ? "skipped" : "pending", why, why ? null : first, at(), why ? at() : null]);
      if (r.rowCount) { n++; log.log(`[announce] stream ${String(e.stream_id)} went live: ${why ? `not posted (${why})` : "posting"}`); }
    }
    return n;
  }

  /** Claim a due row (move its next_at past the lease) → the row, or null when it is not ours to send. */
  async function claim(id: string): Promise<Record<string, unknown> | null> {
    const { rows } = await deps.query(
      `UPDATE site.announcements SET next_at = $3 WHERE id = $1 AND status = 'pending' AND next_at <= $2 RETURNING *`,
      [id, at(), at(LEASE_MS)]);
    return rows[0] ?? null;
  }

  async function finish(id: unknown, status: string, fields: { error?: string | null; eventId?: string | null; tries: number; nextAt?: Date | null }) {
    await deps.query(
      `UPDATE site.announcements SET status = $2, tries = $3, last_error = $4, event_id = COALESCE($5, event_id), next_at = $6,
              done_at = CASE WHEN $2 = 'pending' THEN NULL ELSE $7::timestamptz END WHERE id = $1`,
      [id, status, fields.tries, fields.error ?? null, fields.eventId ?? null, fields.nextAt ?? null, at()]);
  }

  /** One try at one claimed row. */
  async function attempt(row: Record<string, unknown>): Promise<void> {
    const kind = row.kind as AnnouncementView["kind"];
    const tries = (Number(row.tries) || 0) + 1;
    const age = now() - new Date(row.created_at as string).getTime();
    if (kind === "golive") {
      const live = await deps.streamLive().catch(() => null);
      if (live === false) return finish(row.id, "dropped", { error: "the stream ended before it could be posted", tries: tries - 1 });
      if (age > GOLIVE_MAX_AGE_MS) {
        void deps.record?.("golive/matrix", "unexplained", { code: "gave_up", noRetry: true });
        return finish(row.id, "failed", { error: `gave up after ${tries - 1} tries: ${String(row.last_error ?? "not sent")}`, tries: tries - 1 });
      }
    } else if (kind === "manual" && age > MANUAL_MAX_AGE_MS) {
      return finish(row.id, "failed", { error: `gave up after ${tries - 1} tries: ${String(row.last_error ?? "not sent")}`, tries: tries - 1 });
    }
    let body = typeof row.body === "string" ? row.body : null;
    const roomId = typeof row.room_id === "string" && row.room_id ? row.room_id : null;
    // A go-live post's words are made with its credential, from one snapshot, at the first try that
    // may post; they are kept for every retry.
    const compose = body === null;
    const cred: PostCredential = roomId ? await deps.credential({ kind, createdBy: typeof row.created_by === "string" ? row.created_by : null, createdAt: new Date(row.created_at as string).toISOString(), roomId: roomId, ping: row.ping === true }, compose).catch(() => ({ ok: false as const, error: "the account to post as could not be read" })) : { ok: false, error: "no room is chosen" };
    let r: SendResult;
    if (cred.ok && compose) {
      if (typeof cred.text === "string") {
        await deps.query(`UPDATE site.announcements SET body = $2 WHERE id = $1 AND body IS NULL`, [row.id, cred.text]);
        const stored = (await deps.query(`SELECT body FROM site.announcements WHERE id = $1`, [row.id])).rows[0]?.body;
        body = typeof stored === "string" ? stored : null;
      }
    }
    if (!cred.ok) r = { ok: false, error: cred.error, final: cred.final };
    else if (body === null) r = { ok: false, error: "the post's words could not be made" };
    else {
      sending.set(roomId!, (sending.get(roomId!) ?? 0) + 1);
      try {
        r = await deps.send(roomId!, `bb-announce-${String(row.id)}`, announcementContent(body, kind !== "test" && row.ping === true), cred.token)
          .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : "the send failed" }));
        if (r.ok) {
          const t = now();
          for (const [id, until] of sentIds) if (until < t) sentIds.delete(id);
          sentIds.set(r.eventId, t + SENT_KEEP_MS);
        }
      } finally {
        const n = (sending.get(roomId!) ?? 1) - 1;
        if (n > 0) sending.set(roomId!, n); else sending.delete(roomId!);
      }
    }
    if (kind === "golive" && (r.ok || r.final === true)) void deps.record?.("golive/matrix", r.ok ? "ok" : "unexplained", r.ok ? {} : { code: "refused_final", noRetry: true });
    if (r.ok) {
      await finish(row.id, "sent", { tries, eventId: r.eventId });
      log.log(`[announce] ${kind} post ${String(row.id)} sent${tries > 1 ? ` on try ${tries}` : ""}`);
      return;
    }
    const last = kind === "test" || r.final === true;
    await finish(row.id, last ? "failed" : "pending", {
      tries, error: r.error.slice(0, 300),
      nextAt: last ? null : at(RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)]),
    });
    if (tries === 1 && kind !== "test") log.warn(`[announce] ${kind} post ${String(row.id)} not sent: ${r.error}${last ? "" : " — trying again"}`);
  }

  /** Claim and try one row now (the routes' sends), under the process lock. */
  function sendNow(id: string): Promise<void> {
    return exclusive(async () => {
      const row = await claim(id);
      if (row) await attempt(row);
    });
  }

  /** The poll: adopt new events, then every due row in turn. Does nothing while the module is off. */
  function tick(): Promise<void> {
    return exclusive(async () => {
      if (!deps.settings().on) return;
      await adopt();
      const { rows } = await deps.query(
        `SELECT id FROM site.announcements WHERE status = 'pending' AND next_at <= $1 ORDER BY next_at, id LIMIT 20`, [at()]);
      for (const { id } of rows) {
        const row = await claim(String(id));
        if (row) await attempt(row);
      }
    });
  }

  async function byId(id: unknown): Promise<AnnouncementView | null> {
    const { rows } = await deps.query(`SELECT * FROM site.announcements WHERE id = $1`, [id]);
    return rows[0] ? view(rows[0]) : null;
  }

  /** An admin's announcement: one post per `key` (one press). Refusals are words for the admin. */
  async function announce(o: { text: unknown; ping: unknown; key: unknown; by: string }): Promise<{ ok: true; post: AnnouncementView } | { ok: false; status: number; error: string }> {
    const s = deps.settings();
    if (!s.on) return { ok: false, status: 409, error: "the Go-live announcements module is off" };
    if (!s.roomId) return { ok: false, status: 409, error: "choose the room first" };
    const text = typeof o.text === "string" ? o.text.replace(/\r\n?/g, "\n").trim() : "";
    if (!text) return { ok: false, status: 400, error: "write the announcement first" };
    if (text.length > MAX_MANUAL) return { ok: false, status: 400, error: `the announcement is longer than ${MAX_MANUAL} characters` };
    if (typeof o.key !== "string" || !KEY.test(o.key)) return { ok: false, status: 400, error: "the request has no key" };
    await deps.query(
      `INSERT INTO site.announcements (kind, request_key, room_id, body, ping, status, next_at, created_by, created_at)
       VALUES ('manual', $1, $2, $3, $4, 'pending', $5, $6, $5) ON CONFLICT (request_key) DO NOTHING`,
      [o.key, s.roomId, text, o.ping === true, at(), o.by.slice(0, 200)]);
    const { rows } = await deps.query(`SELECT id FROM site.announcements WHERE request_key = $1`, [o.key]);
    const id = String(rows[0]?.id ?? "");
    if (!id) return { ok: false, status: 500, error: "the announcement was not saved" };
    await sendNow(id);
    const post = await byId(id);
    return post ? { ok: true, post } : { ok: false, status: 500, error: "the announcement was not saved" };
  }

  /** The Test button: one clearly marked line, never a ping, one try; the answer says how it went. */
  async function test(o: { site: string; by: string }): Promise<{ ok: true; post: AnnouncementView } | { ok: false; status: number; error: string }> {
    const s = deps.settings();
    if (!s.on) return { ok: false, status: 409, error: "the Go-live announcements module is off" };
    if (!s.roomId) return { ok: false, status: 409, error: "choose the room first" };
    const { rows } = await deps.query(
      `INSERT INTO site.announcements (kind, room_id, body, ping, status, next_at, created_by, created_at)
       VALUES ('test', $1, $2, false, 'pending', $3, $4, $3) RETURNING id`,
      [s.roomId, testText(o.site), at(), o.by.slice(0, 200)]);
    await sendNow(String(rows[0]!.id));
    const post = await byId(rows[0]!.id);
    return post ? { ok: true, post } : { ok: false, status: 500, error: "the test was not saved" };
  }

  /** The account it posts as changed (entering or leaving "me", another enrolment): every post still
   *  waiting is dropped with `reason`, so nothing queued under one account is sent under another.
   *  Under the process lock, so a send in flight finishes first. */
  function dropPending(reason: string): Promise<number> {
    return exclusive(async () => (await deps.query(
      `UPDATE site.announcements SET status = 'dropped', last_error = $1, next_at = NULL, done_at = $2 WHERE status = 'pending'`,
      [reason.slice(0, 300), at()])).rowCount ?? 0);
  }

  /** Is this event one of this process's posts: sent just now (its id), or a send into that room in
   *  flight this moment? */
  function ownPost(roomId: string, eventId: string): boolean {
    const until = sentIds.get(eventId);
    return (until !== undefined && until >= now()) || (sending.get(roomId) ?? 0) > 0;
  }

  /** The newest posts, for the card. */
  async function recent(limit = 20): Promise<AnnouncementView[]> {
    const { rows } = await deps.query(`SELECT * FROM site.announcements ORDER BY created_at DESC, id DESC LIMIT $1`, [limit]);
    return rows.map(view);
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  function start() {
    if (timer) return;
    const run = () => { tick().catch((e: unknown) => log.warn(`[announce] ${e instanceof Error ? e.message : String(e)}`)); };
    timer = setInterval(run, POLL_MS);
    timer.unref?.();
    run();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { tick, adopt, announce, test, recent, dropPending, ownPost, start, stop };
}
