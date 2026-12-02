// "Post as me": the go-live announcements posted under the signed-in admin's OWN account, with no
// token typed. The site asks its homeserver's account server (MAS) for a session of that one
// account through the admin API (a personal session: lasting, revocable, no browser needed), names
// its device "Announcements (<site>)", and keeps the token as a secret setting. SERVER ONLY; the
// requests are injected (announceServer.ts wires the real ones).
//
// The session has its OWN device id, never a browser's: a browser session's device is bound to its
// crypto store for life (vault systems/matrix-crypto.md), and this one never uploads keys. A device
// scope is required — without one Synapse cannot key the transaction id, and a retried post would
// not be the same event. Measured on MAS 1.26 / Synapse 1.162 (vault systems/announcements.md).
//
// Who: always the caller's own account, named by the server-side session; nothing in a request
// names the account. Ending: "Stop using my account" REVOKES the session at MAS (which deletes its
// device, so the token dies at once), then forgets it. Enrolling again ends every earlier
// announcements session of that account first, so MAS never holds two.

import type { MasAdmin } from "../matrixMasAdmin.ts";

/** Every announcements device id starts so: the sweep finds earlier ones by it.
 *  @test-only exported so the tests can recognise the device on the real server. */
export const ANNOUNCE_DEVICE_PREFIX = "BBANNOUNCE";
const DEVICE_SCOPE = "urn:matrix:client:device:";
/** The client-server API (MAS has no narrower scope that can post a message), and the device. */
const API_SCOPE = "urn:matrix:client:api:*";

/** What the site keeps (the secret setting announce.meSession, one JSON line). */
export type MeSession = { v: 1; userId: string; sessionId: string; deviceId: string; since: string; token: string };

export function parseMeSession(raw: unknown): MeSession | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<MeSession>;
    if (j.v !== 1) return null;
    for (const k of ["userId", "sessionId", "deviceId", "since", "token"] as const) if (typeof j[k] !== "string" || !j[k]) return null;
    return j as MeSession;
  } catch { return null; }
}

/** The token last, so the settings pages' "…abcd" of a stored secret shows the date's tail, not the token's. */
export function serializeMeSession(m: Omit<MeSession, "v">): string {
  return JSON.stringify({ v: 1, userId: m.userId, sessionId: m.sessionId, deviceId: m.deviceId, token: m.token, since: m.since });
}

export type PostingMode = "me" | "account";
/**
 * Post as, from `announce.as` as STORED or set by a server variable (null when neither: its
 * default), and whether a separate account is typed (its id or token, database or env). Unset +
 * a typed account = a site that posted through that account before the choice existed: it keeps
 * doing so. Unset and nothing typed = the default, me.
 */
export function resolvePostingMode(stored: unknown, accountTyped: boolean): PostingMode {
  if (stored === "me" || stored === "account") return stored;
  return accountTyped ? "account" : "me";
}

/** Settings that decide what is said under the enrolled person's name, where, and whether everyone
 *  is pinged: in "me" mode only that person changes them. */
export const OWNER_KEYS: ReadonlySet<string> = new Set(["announce.template", "announce.ping", "announce.roomId"]);

/**
 * Words posted under a person's own account are only ever that person's: in "me" mode the post by
 * hand, Test and Join (`post`), and the go-live message, the ping and the room (`change`), are for
 * the enrolled person alone — `caller` is the server-side session's id, never the body's. Another
 * admin gets these words. A separate account (or nobody enrolled) is everyone's, as before.
 */
export function meRefusal(o: { mode: PostingMode; keptUserId: string | null; name: string | null; caller: string; act: "post" | "change" }): string | null {
  if (o.mode !== "me" || !o.keptUserId || o.keptUserId === o.caller) return null;
  const n = o.name || o.keptUserId;
  return o.act === "post"
    ? `Announcements post as ${n}. Only ${n} can post one by hand; choose A separate account to share this.`
    : `Announcements post as ${n}. Only ${n} can change the go-live message, the ping or the room; choose A separate account to share this.`;
}

/**
 * The Post as choice through the Admin Panel's edit. Leaving "me" ENDS the kept session first (so
 * coming back always takes a fresh Use my account by the person themself); entering "me" is only
 * Use my account — an edit to "me", or clearing the key (its default is me), is refused.
 */
export function asEditRule(to: unknown): { ok: true; endSession: true } | { ok: false; error: string } {
  return to === "account" ? { ok: true, endSession: true }
    : { ok: false, error: "Post as: Me is chosen by pressing Use my account (that makes your own session); it is not set by an edit" };
}

const LABEL: Record<string, string> = { "announce.template": "the go-live message", "announce.ping": "the ping", "announce.roomId": "the room" };

/**
 * Checked at every post in "me" mode, whatever path wrote the settings (the Admin Panel, stream-api's
 * own routes, the host, a restore, a server variable): each setting a post depends on is either
 * untouched (its default) or was last saved by the enrolled person. A go-live post depends on the
 * message, the ping and the room; a post by hand or a test only on the room. Else the words for
 * the refusal, and nothing is posted.
 */
export function notTheirs(o: { keptUserId: string; who: string; kind: "golive" | "manual" | "test"; rows: readonly { key: string; updatedBy: string }[]; envKeys: readonly string[] }): string | null {
  const keys = o.kind === "golive" ? ["announce.template", "announce.ping", "announce.roomId"] : ["announce.roomId"];
  const bad = keys.filter((k) => o.envKeys.includes(k) || o.rows.some((r) => r.key === k && r.updatedBy !== o.keptUserId));
  if (!bad.length) return null;
  const what = bad.map((k) => LABEL[k]).join(" and ");
  return `${what} ${bad.length > 1 ? "were" : "was"} last set by someone other than ${o.who}, so the site does not post it as them: ${o.who} saves ${bad.length > 1 ? "them" : "it"} again, or choose A separate account`;
}

/** The queued post a send is about: who made it, when, where, with or without the ping. */
export type PostRow = { kind: "golive" | "manual" | "test"; createdBy: string | null; createdAt: string; roomId: string; ping: boolean };

/**
 * Checked on the ROW at every send in "me" mode (the settings may have changed since it was
 * queued): a post by hand or a test only when the enrolled person made it; a go-live post only when
 * queued after their session began, with the ping they set; any post only into the room they set.
 * Else the words for the final refusal.
 */
export function rowRefusal(o: { keptUserId: string; keptSince: string; who: string; row: PostRow; roomSetting: string | null; pingSetting: boolean }): string | null {
  const r = o.row;
  if (r.kind !== "golive" && r.createdBy !== o.keptUserId) return `this post was made by someone other than ${o.who}, so it is not sent as them`;
  if (r.kind === "golive" && !(Date.parse(r.createdAt) > Date.parse(o.keptSince))) return `this go-live post was queued before ${o.who}'s account was in use, so it is not sent as them`;
  if (r.roomId !== o.roomSetting) return `this post's room is not the room ${o.who} chose, so it is not sent as them`;
  if (r.kind === "golive" && r.ping !== o.pingSetting) return `this go-live post's ping is not the one ${o.who} set, so it is not sent as them`;
  return null;
}

export type MeDeps = {
  admin: MasAdmin;
  /** This homeserver's client-server base URL, and its server name. */
  homeserver: () => string;
  serverName: () => string;
  siteName: () => string;
  /** The kept session's identity (never its token), and the one writer of it (null = forget). */
  read: () => { userId: string; sessionId: string } | null;
  write: (m: MeSession | null, by: string) => Promise<boolean>;
  fetch?: typeof fetch;
  now?: () => number;
  randomId?: () => string;
  log?: Pick<Console, "log" | "warn">;
};

export type MeResult = { ok: true; userId: string; since: string } | { ok: false; status: number; error: string };

const CODE_WORDS: Record<string, string> = {
  not_allowed: "this server's sign-in service (MAS) does not let the site manage sessions, so the site cannot post as you. Choose A separate account, or let the site be one of MAS's admin clients",
  unreachable: "the sign-in service (MAS) did not answer: try again in a minute",
};
const words = (code: string) => CODE_WORDS[code] ?? `the sign-in service (MAS) answered ${code}: try again in a minute`;

function randomDeviceId(): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const b = crypto.getRandomValues(new Uint8Array(10));
  return ANNOUNCE_DEVICE_PREFIX + Array.from(b, (x) => A[x % 26]).join("");
}

export function createAnnounceMe(deps: MeDeps) {
  const f = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  const newDevice = deps.randomId ?? randomDeviceId;
  const admin = deps.admin;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  /** End one session at MAS. Already ended or gone counts as ended. */
  async function revoke(token: string, sessionId: string): Promise<boolean> {
    try {
      const r = await f(`${admin.base}/personal-sessions/${encodeURIComponent(sessionId)}/revoke`, { method: "POST", headers: auth(token), signal: AbortSignal.timeout(10_000) });
      await r.body?.cancel().catch(() => {});
      return r.ok || r.status === 404 || r.status === 409;
    } catch { return false; }
  }

  /** The account's active announcements sessions at MAS (by the device id this module gives them). */
  async function ours(token: string, masUserId: string): Promise<string[] | null> {
    const q = new URLSearchParams({ "filter[actor_user]": masUserId, "filter[status]": "active", "page[first]": "100" });
    try {
      const r = await f(`${admin.base}/personal-sessions?${q}`, { headers: auth(token), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) { await r.body?.cancel().catch(() => {}); return null; }
      const j = (await r.json().catch(() => null)) as { data?: { id?: unknown; attributes?: { scope?: unknown } }[] } | null;
      if (!Array.isArray(j?.data)) return null;
      return j.data
        .filter((d) => typeof d?.id === "string" && typeof d.attributes?.scope === "string"
          && d.attributes.scope.split(" ").some((s) => s.startsWith(DEVICE_SCOPE + ANNOUNCE_DEVICE_PREFIX)))
        .map((d) => d.id as string);
    } catch { return null; }
  }

  async function masUserId(token: string, localpart: string): Promise<{ ok: true; id: string } | { ok: false; status: number; error: string }> {
    try {
      const r = await f(`${admin.base}/users/by-username/${encodeURIComponent(localpart)}`, { headers: auth(token), signal: AbortSignal.timeout(10_000) });
      if (r.status === 404) return { ok: false, status: 409, error: "the sign-in service (MAS) has no account of that name" };
      if (!r.ok) return { ok: false, status: 502, error: words(`http_${r.status}`) };
      const j = (await r.json().catch(() => null)) as { data?: { id?: unknown; attributes?: { deactivated_at?: unknown; locked_at?: unknown } } } | null;
      if (typeof j?.data?.id !== "string") return { ok: false, status: 502, error: words("bad_response") };
      if (j.data.attributes?.deactivated_at || j.data.attributes?.locked_at) return { ok: false, status: 409, error: "your account is locked or deactivated at the sign-in service (MAS)" };
      return { ok: true, id: j.data.id };
    } catch { return { ok: false, status: 502, error: words("unreachable") }; }
  }

  /** The homeserver's word on whose token it is, and its device. */
  async function whoami(token: string): Promise<{ userId: string; deviceId: string | null } | null> {
    try {
      const r = await f(`${deps.homeserver().replace(/\/+$/, "")}/_matrix/client/v3/account/whoami`, { headers: auth(token), signal: AbortSignal.timeout(10_000), cache: "no-store" });
      if (!r.ok) { await r.body?.cancel().catch(() => {}); return null; }
      const j = (await r.json().catch(() => null)) as { user_id?: unknown; device_id?: unknown } | null;
      return typeof j?.user_id === "string" ? { userId: j.user_id, deviceId: typeof j.device_id === "string" ? j.device_id : null } : null;
    } catch { return null; }
  }

  /**
   * Post as `matrixId` — the CALLER, an admin, named by the server-side session. Ends every earlier
   * announcements session (this account's, and the kept one of whoever enrolled before), mints one,
   * names its device, keeps it. Nothing is minted when an earlier one could not be ended.
   */
  async function enrol(matrixId: string): Promise<MeResult> {
    const server = deps.serverName();
    const m = /^@([^:]+):(.+)$/.exec(matrixId);
    if (!m || m[2] !== server) return { ok: false, status: 409, error: `your account is on another server (${m?.[2] ?? "unknown"}): the site can post as an account of ${server} only. Choose A separate account` };
    const localpart = m[1]!;
    const t = await admin.token(AbortSignal.timeout(10_000));
    if (!t.ok) return { ok: false, status: t.code === "not_allowed" ? 409 : 502, error: words(t.code) };
    const user = await masUserId(t.token, localpart);
    if (!user.ok) return user;

    const kept = deps.read();
    const earlier = await ours(t.token, user.id);
    if (earlier === null) return { ok: false, status: 502, error: "the site could not list your earlier announcements sessions at the sign-in service (MAS): try again in a minute" };
    const toEnd = new Set(earlier);
    if (kept) toEnd.add(kept.sessionId);
    for (const id of toEnd) {
      if (!(await revoke(t.token, id))) return { ok: false, status: 502, error: "an earlier announcements session could not be ended at the sign-in service (MAS), so no new one was made: try again in a minute" };
    }

    const deviceId = newDevice();
    const name = `Announcements (${deps.siteName()})`.slice(0, 120);
    let sessionId: string, token: string;
    try {
      const r = await f(`${admin.base}/personal-sessions`, {
        method: "POST", headers: { ...auth(t.token), "Content-Type": "application/json" },
        body: JSON.stringify({ actor_user_id: user.id, human_name: name, scope: `${API_SCOPE} ${DEVICE_SCOPE}${deviceId}` }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) { await r.body?.cancel().catch(() => {}); return { ok: false, status: 502, error: words(`http_${r.status}`) }; }
      const j = (await r.json().catch(() => null)) as { data?: { id?: unknown; attributes?: { access_token?: unknown } } } | null;
      if (typeof j?.data?.id !== "string" || typeof j.data.attributes?.access_token !== "string") return { ok: false, status: 502, error: words("bad_response") };
      sessionId = j.data.id; token = j.data.attributes.access_token;
    } catch { return { ok: false, status: 502, error: words("unreachable") }; }

    const undo = async (error: string): Promise<MeResult> => {
      if (!(await revoke(t.token, sessionId))) log.warn("[announce] a new announcements session could not be ended after a failed enrolment; the next Use my account ends it");
      return { ok: false, status: 502, error };
    };
    const who = await whoami(token);
    if (!who || who.userId !== matrixId || who.deviceId !== deviceId) return undo("the homeserver did not accept the new session as your account: try again in a minute");
    // The name people see in their devices list (Element, the site's own Settings). Best effort.
    try {
      const r = await f(`${deps.homeserver().replace(/\/+$/, "")}/_matrix/client/v3/devices/${encodeURIComponent(deviceId)}`, {
        method: "PUT", headers: { ...auth(token), "Content-Type": "application/json" }, body: JSON.stringify({ display_name: name }), signal: AbortSignal.timeout(10_000),
      });
      await r.body?.cancel().catch(() => {});
    } catch { /* the device keeps its id as its name */ }

    const since = new Date(now()).toISOString();
    if (!(await deps.write({ v: 1, userId: matrixId, sessionId, deviceId, since, token }, matrixId).catch(() => false))) return undo("the site could not keep the new session: try again in a minute");
    log.log(`[announce] the announcements now post as ${matrixId} (its own device ${deviceId})`);
    return { ok: true, userId: matrixId, since };
  }

  /** Stop: end the kept session at MAS, then forget it. Kept when MAS could not be asked. */
  async function stop(by: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const kept = deps.read();
    if (!kept) return { ok: true };
    const t = await admin.token(AbortSignal.timeout(10_000));
    if (!t.ok) return { ok: false, status: 502, error: `${words(t.code)}. The session is kept until it can be ended` };
    if (!(await revoke(t.token, kept.sessionId))) return { ok: false, status: 502, error: "the sign-in service (MAS) did not end the session: try again in a minute" };
    if (!(await deps.write(null, by).catch(() => false))) return { ok: false, status: 502, error: "the session was ended, but the site could not forget it: press Stop again" };
    log.log(`[announce] the announcements no longer post as ${kept.userId}`);
    return { ok: true };
  }

  /** Can the site mint at all (the admin API allows it)? For the card's one line. */
  async function available(): Promise<"ok" | "not_allowed" | "unreachable"> {
    const t = await admin.token(AbortSignal.timeout(8_000));
    return t.ok ? "ok" : t.code === "not_allowed" ? "not_allowed" : "unreachable";
  }

  return { enrol, stop, available };
}
