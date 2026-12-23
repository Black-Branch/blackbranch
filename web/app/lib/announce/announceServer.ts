// The go-live announcements, wired to the real site: settings from the instance layer, the queue in
// Postgres, the homeserver at the site's own Matrix address, and what the site knows when it posts
// (goLiveFacts.ts: the streamer's name, the platforms live now, the title they show, the site's
// link). SERVER ONLY. announcer.ts holds the rules; this file only supplies them.

import pool from "@/lib/db";
import { instanceBool, instanceResolve, instanceString, reloadInstanceConfig } from "../instanceConfigServer.ts";
import { matrixBaseUrl, matrixServerName } from "../matrixConfig.ts";
import { masAdmin } from "../matrixMasAdmin.ts";
import { writeInstanceValue, clearInstanceValue } from "../instanceAdminServer.ts";
import { siteName } from "../siteName.ts";
import { goLiveFacts, previewFacts, streamLiveNow } from "../goLiveFacts.ts";
import { DOCTOR } from "../doctor.generated.mjs";
import { createAnnouncer, type AnnounceSettings, type AnnouncementView, type Query } from "./announcer.ts";
import { createAnnounceMatrix, type RoomFacts } from "./announceMatrix.ts";
import { templateProblem, type GoLiveFacts } from "./announceText.ts";
import { everydayReady } from "./announceSetup.ts";
import { asEditRule, createAnnounceMe, serializeMeSession, type PostingMode, type PostRow } from "./announceMe.ts";
import { announceMode } from "./announceMode.ts";
import { authorize, type Snapshot } from "./announceAuth.ts";
import { keptIdentity, meRefusalFor, snapshot } from "./announceSnapshot.ts";
import { leftOutLine, wordsFor, type LeftOut } from "./announceWords.ts";
import { recordDelivery } from "../deliveries.ts";

function announceSettings(): AnnounceSettings {
  return {
    on: instanceBool("modules.announce"),
    roomId: instanceString("announce.roomId"),
    template: instanceString("announce.template"),
    onGoLive: instanceBool("announce.onGoLive"),
    ping: instanceBool("announce.ping"),
  };
}

const mode = (): PostingMode => announceMode();
const displayName = (matrixId: string) =>
  pool.query<{ display_name: string | null }>(`SELECT display_name FROM site.users WHERE matrix_id = $1`, [matrixId]).then((r) => r.rows[0]?.display_name || null).catch(() => null);

/** A queued post's token: decided by `authorize` on one fresh snapshot (announceAuth.ts); with
 *  `compose`, also its words, made there from that snapshot. The platforms are read BEFORE the
 *  snapshot: every title the site sends is recorded before it is sent, so a title seen here is in
 *  the records the snapshot reads after it. */
async function credential(row: PostRow, compose: boolean) {
  const facts = compose && row.kind === "golive" ? await goLiveFacts() : undefined;
  const r = authorize(await snapshot(), { kind: row.kind, row, compose: facts });
  return r.ok ? { ok: true as const, token: r.token, text: r.text } : { ok: false as const, error: r.error, final: r.final };
}

const CHANGED = "dropped: the account the posts go out as changed before it was sent";

/** The Admin Panel's edit of Post as (announce.as): leaving "me" ends the kept session at MAS first;
 *  entering "me" is Use my account only. → a refusal, or null to go on with the write. */
export async function announceAsEdit(to: unknown, by: string): Promise<{ status: number; body: unknown } | null> {
  const rule = asEditRule(to);
  if (!rule.ok) return { status: 403, body: { error: rule.error } };
  const wasMe = !!keptIdentity();
  const r = await me.stop(by);
  if (!r.ok) return { status: r.status, body: { error: `${r.error}. Post as was not changed` } };
  if (wasMe) await announcer().dropPending(CHANGED);
  return null;
}

const me = createAnnounceMe({
  admin: masAdmin(), homeserver: matrixBaseUrl, serverName: matrixServerName, siteName,
  read: keptIdentity,
  // Written through the one settings writer (stream-api), as the admin who pressed.
  write: async (m, by) => {
    const r = m ? await writeInstanceValue("announce.meSession", serializeMeSession(m), by, { asWriter: true }) : await clearInstanceValue("announce.meSession", by, { asWriter: true });
    if (r.status !== 200) return false;
    await reloadInstanceConfig();
    return true;
  },
});

const query: Query = (sql, params) => pool.query(sql, params as unknown[]) as unknown as ReturnType<Query>;
const matrix = createAnnounceMatrix({ base: matrixBaseUrl });

const HOLDER = Symbol.for("blackbranch.announcer");
type Holder = { [HOLDER]?: ReturnType<typeof createAnnouncer> };
/** The process's one announcer (the routes and the poll share its lock). */
export function announcer() {
  const g = globalThis as Holder;
  g[HOLDER] ??= createAnnouncer({
    query, settings: announceSettings, credential,
    streamLive: streamLiveNow,
    send: (roomId, txnId, content, token) => matrix.send(roomId, txnId, content, token),
    record: recordDelivery,
  });
  return g[HOLDER];
}

/** instrumentation.ts: the poll runs for the life of the process (a tick does nothing while off). */
export function startAnnouncer() {
  announcer().start();
}

/** `canPost`: the account the posts go out as may post there now (only asked while posting as yourself). */
export type AnnounceRoom = { id: string; name: string; canPost?: boolean };
/** The rooms of the community the room picker offers (the panel's rows that have a room). */
async function communityRooms(): Promise<AnnounceRoom[]> {
  const { rows } = await pool.query<{ matrix_room_id: string; name: string }>(
    `SELECT matrix_room_id, name FROM site.community_rooms WHERE matrix_room_id IS NOT NULL AND NOT archived ORDER BY name, id`);
  return rows.map((r) => ({ id: r.matrix_room_id, name: r.name }));
}

/** The Doctor's facts (and the page's check): never the token, never a message. */
export async function announceFacts(snap?: Snapshot): Promise<Record<string, unknown>> {
  const s = announceSettings();
  const sn = snap ?? await snapshot();
  const me = sn.mode === "me" ? sn.me : null;
  const account = sn.mode === "me" ? me?.userId ?? null : sn.accountId;
  const own = sn.mode === "me"
    ? { meUser: me?.userId ?? null, meSince: me?.since ?? null, ...(me ? { meName: sn.meName, meAdmin: sn.meAdmin, meForeign: goLiveRefusal(sn) } : {}) }
    : {};
  const tokenSet = sn.mode === "me" ? !!me : sn.accountTokenSet;
  const base = { on: s.on, as: sn.mode, ...own, roomSet: !!s.roomId, tokenSet, account, ping: s.ping, onGoLive: s.onGoLive, templateError: s.template ? templateProblem(s.template) : null };
  // The read-only check, through the one door.
  const check = authorize(sn, { kind: "check" });
  if (!s.on || !s.roomId || !check.ok) return base;
  const [room, facts, last] = await Promise.all([
    pool.query<{ name: string }>(`SELECT name FROM site.community_rooms WHERE matrix_room_id = $1`, [s.roomId]).then((r) => r.rows[0]?.name ?? null).catch(() => null),
    matrix.check(s.roomId, check.token),
    pool.query<{ status: string; last_error: string | null }>(`SELECT status, last_error FROM site.announcements WHERE kind = 'golive' ORDER BY created_at DESC LIMIT 1`)
      .then((r) => (r.rows[0] ? { status: r.rows[0].status, error: r.rows[0].last_error } : null)).catch(() => null),
  ]);
  return { ...base, roomName: room, ...roomFactsOut(facts), last };
}
/** Would a go-live post be refused now for a setting someone else set (the Doctor's words)? */
function goLiveRefusal(sn: Snapshot): string | null {
  if (sn.meAdmin !== true) return null;
  const r = authorize(sn, { kind: "golive" });
  return r.ok ? null : r.error;
}
const roomFactsOut = (f: RoomFacts) => ({ userId: f.userId, tokenError: f.tokenError, joined: f.joined, power: f.power, postLevel: f.postLevel, notifyLevel: f.notifyLevel, modLevel: f.modLevel, encrypted: f.encrypted, roomError: f.roomError });

/** The Doctor's own row for these facts: the page shows exactly what the Doctor says. */
function announceVerdict(facts: Record<string, unknown>) {
  const rows = DOCTOR.evaluate({ host: null, hostState: "none", site: { announce: facts }, siteError: null });
  const r = rows.find((x: { id: string }) => x.id === "alerts.announce")!;
  return { status: r.status as "ok" | "warn" | "fail" | "grey", detail: r.detail as string, fix: r.fix as string };
}

/** A setting as the Stream tab's card shows it: its value, whether it is saved on the site, and the
 *  server variable that sets it (then it is changed there, not on the card). */
function held(key: string) {
  const r = instanceResolve(key);
  return { value: r.value, stored: r.source === "database", env: r.source === "env" ? r.envName : null };
}

export type AnnounceView = {
  on: boolean;
  /** Who the posts go out as (the setup page's "Post as"; the Stream tab's card names it). */
  postAs: {
    mode: PostingMode;
    /** The server variable that sets the choice (then it is changed there). */
    env: string | null;
    /** The enrolled account, while posting as yourself. */
    me: { userId: string; name: string | null; since: string } | null;
    /** The separate account's id, while posting as it. */
    account: string | null;
    /** The admin looking (setup page only), and whether the site may make a session at all. */
    you?: { userId: string; name: string | null };
    available?: "ok" | "not_allowed" | "unreachable";
    /** Another admin's own account is in use: what this admin may not do, in words (else null). */
    only: { post: string; change: string } | null;
  };
  roomId: string | null;
  rooms: AnnounceRoom[];
  check: ReturnType<typeof announceVerdict>;
  recent: AnnouncementView[];
  /** The setup is done: the Stream tab's card shows its controls (announceSetup.ts). */
  ready: boolean;
  /** The everyday settings the Stream tab's card edits. */
  everyday: {
    onGoLive: { on: boolean; env: string | null };
    ping: { on: boolean; env: string | null };
    template: { value: string | null; stored: boolean; env: string | null };
  };
  /** What a go-live post would say now, shaped as the post is: only when asked (it reads the
   *  platforms) and set up. */
  preview?: GoLiveFacts;
  /** Posting as someone's own account: one plain line per placeholder their go-live post leaves out
   *  (announceWords.ts), and whether a title this admin sends from Stream info would go in. */
  words?: { leftOut: { placeholder: LeftOut["placeholder"]; line: string }[]; typedTitleCounts: boolean };
};

/** The rooms, those the kept account may post in first (marked); unchanged when it cannot be asked. */
async function postableFirst(rooms: AnnounceRoom[], sn: Snapshot): Promise<AnnounceRoom[]> {
  const c = authorize(sn, { kind: "check" });
  if (!c.ok) return rooms;
  const can = await matrix.postable(rooms.map((r) => r.id), c.token).catch(() => null);
  return can ? rooms.map((r) => ({ ...r, canPost: can.has(r.id) })).sort((x, y) => Number(y.canPost) - Number(x.canPost)) : rooms;
}

export async function announceStatus({ preview = false, adminId = null }: { preview?: boolean; adminId?: string | null } = {}): Promise<AnnounceView> {
  const s = announceSettings();
  const sn = await snapshot();
  const [rooms, facts, recent] = await Promise.all([communityRooms().catch(() => []), announceFacts(sn), announcer().recent(20).catch(() => [])]);
  const check = announceVerdict(facts);
  const ready = everydayReady(facts, check.status);
  const go = held("announce.onGoLive"), ping = held("announce.ping"), tpl = held("announce.template"), as = held("announce.as");
  const everyday = {
    onGoLive: { on: go.value === true, env: go.env },
    ping: { on: ping.value === true, env: ping.env },
    template: { value: typeof tpl.value === "string" ? tpl.value : null, stored: tpl.stored, env: tpl.env },
  };
  const kept = sn.mode === "me" ? sn.me : null;
  const postAs: AnnounceView["postAs"] = {
    mode: sn.mode, env: as.env,
    me: kept ? { userId: kept.userId, name: sn.meName, since: kept.since } : null,
    account: sn.mode === "account" ? sn.accountId : null,
    only: null,
  };
  if (adminId) {
    const [post, change] = await Promise.all([meRefusalFor(adminId, "post"), meRefusalFor(adminId, "change")]);
    if (post && change) postAs.only = { post, change };
  }
  // The setup page (never the Stream tab's preview): who is looking, whether a session can be made,
  // and the rooms sorted so the ones that account can post in come first.
  let sorted = rooms;
  if (adminId && !preview) {
    postAs.you = { userId: adminId, name: await displayName(adminId) };
    if (s.on) postAs.available = await me.available();
    if (s.on && kept) sorted = await postableFirst(rooms, sn);
  }
  // What the go-live post would say: shaped exactly as the post is (announceWords.ts on this
  // snapshot), so the preview is the post. Read for the preview, and while posting as someone for
  // the lines saying what their post leaves out.
  const raw = (preview && ready) || (s.on && kept) ? await previewFacts().catch(() => null) : null;
  const shaped = raw ? wordsFor({ enrolled: kept?.userId ?? null, streamer: sn.streamer, titleSets: sn.titleSets, facts: raw }) : null;
  const words = kept && shaped ? await wordsView(shaped.leftOut, kept.userId, sn.meName, adminId, raw!.site) : null;
  return {
    on: s.on, postAs, roomId: s.roomId, rooms: sorted, check, recent, ready, everyday,
    ...(preview && ready && shaped ? { preview: shaped.facts } : {}), ...(words ? { words } : {}),
  };
}

/** The lines for what a post under `enrolled`'s account leaves out, for the admin looking. */
async function wordsView(leftOut: LeftOut[], enrolled: string, enrolledName: string | null, viewer: string | null, site: string): Promise<NonNullable<AnnounceView["words"]>> {
  const ids = [...new Set(leftOut.flatMap((l) => (l.by ? [l.by] : [])))];
  const names: Record<string, string | null> = {};
  await Promise.all(ids.map(async (id) => { names[id] = await displayName(id); }));
  const yours = viewer === enrolled ? "your account" : `${enrolledName || enrolled}'s account`;
  return { leftOut: leftOut.map((l) => ({ placeholder: l.placeholder, line: leftOutLine(l, { names, yours, site }) })), typedTitleCounts: viewer === enrolled };
}

/** The page's Join button: the account joins the chosen room (it needs an invite, or a room it may join). */
async function announceJoin(caller: string): Promise<{ status: number; body: unknown }> {
  const s = announceSettings();
  if (!s.on) return { status: 409, body: { error: "the Go-live announcements module is off" } };
  const sn = await snapshot();
  if (!sn.roomSetting) return { status: 409, body: { error: "choose the room first" } };
  const c = authorize(sn, { kind: "join", caller });
  if (!c.ok) return { status: 403, body: { error: c.error } };
  const r = await matrix.join(sn.roomSetting, c.token);
  return r.ok ? { status: 200, body: { ok: true } } : { status: 502, body: { error: r.error } };
}

/** The Test button and an admin's announcement, for the route. */
export async function announceAction(body: Record<string, unknown>, adminId: string): Promise<{ status: number; body: unknown }> {
  if (body.action === "join") return announceJoin(adminId);
  // A test line or words by hand: asked of the one door before anything is queued (adminId is the
  // server-side session's id); the queued row is asked again at every send.
  if (body.action === "test" || body.action === "announce") {
    const kind = body.action === "test" ? "test" : "manual";
    const c = authorize(await snapshot(), { kind, caller: adminId });
    if (!c.ok && c.final) return { status: 403, body: { error: c.error } };
  }
  // Post as the caller's own account: named by the server-side session (adminId), never the body.
  if (body.action === "useMe") {
    if (!announceSettings().on) return { status: 409, body: { error: "the Go-live announcements module is off" } };
    if (held("announce.as").env && mode() !== "me") return { status: 409, body: { error: "Post as is set on the server (ANNOUNCE_AS): change it there" } };
    const r = await me.enrol(adminId);
    if (!r.ok) return { status: r.status, body: { error: r.error } };
    // Entering "me" or replacing the kept session: nothing queued before is sent under this name.
    await announcer().dropPending(CHANGED);
    // Entering "me" happens here only, after the session is made.
    if (mode() !== "me") {
      const w = await writeInstanceValue("announce.as", "me", adminId);
      if (w.status !== 200) return { status: 502, body: { error: "your session was made, but Post as could not be switched to Me: press Use my account again" } };
      await reloadInstanceConfig();
    }
    return { status: 200, body: { ok: true, userId: r.userId, since: r.since } };
  }
  if (body.action === "stopMe") {
    const had = !!keptIdentity();
    const r = await me.stop(adminId);
    if (!r.ok) return { status: r.status, body: { error: r.error } };
    if (had) await announcer().dropPending(CHANGED);
    return { status: 200, body: { ok: true } };
  }
  if (body.action === "test") {
    const r = await announcer().test({ site: siteName(), by: adminId });
    return r.ok ? { status: 200, body: { post: r.post } } : { status: r.status, body: { error: r.error } };
  }
  if (body.action === "announce") {
    const r = await announcer().announce({ text: body.text, ping: body.ping, key: body.key, by: adminId });
    return r.ok ? { status: 200, body: { post: r.post } } : { status: r.status, body: { error: r.error } };
  }
  return { status: 400, body: { error: "unknown action" } };
}

/** The push gateway's question: is this event one of the site's announcement posts (which notify
 *  as "An announcement" / a go-live already)? A separate account: anything it sends. The owner's own
 *  account: only THE post — its event id as recorded or as the send returned it, or a send into
 *  that room in flight this moment (the homeserver can call before the answer arrives). A post
 *  merely waiting to be retried says nothing about the owner's other messages, which notify. */
export async function isAnnouncementPost(e: { sender: string; roomId: string; eventId: string }): Promise<boolean> {
  if (mode() === "account") return e.sender === instanceString("announce.accountId");
  const kept = keptIdentity();
  if (!kept || e.sender !== kept.userId) return false;
  if (announcer().ownPost(e.roomId, e.eventId)) return true;
  const { rows } = await pool.query(`SELECT 1 FROM site.announcements WHERE room_id = $1 AND event_id = $2 LIMIT 1`, [e.roomId, e.eventId]);
  return rows.length > 0;
}
