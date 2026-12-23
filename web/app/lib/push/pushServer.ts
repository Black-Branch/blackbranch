// Notifications on people's devices, wired to the real site: the switch and the push key from the
// settings layer (stream-api makes the key: push-keys.js), the queue in Postgres, the go-live facts,
// the guarded transport, the person's own Matrix session for their pusher. SERVER ONLY.
// pushSender.ts, pushDevices.ts, matrixPusher.ts and matrixGateway.ts hold the rules.

import pool from "@/lib/db";
import { instanceBool, instanceList, instanceResolve } from "../instanceConfigServer.ts";
import { installValue } from "../installValues.ts";
import { siteName } from "../siteName.ts";
import { siteIcon } from "../siteIcons.ts";
import { goLiveFacts, streamLiveNow } from "../goLiveFacts.ts";
import { linkedMatrixIds } from "../canonicalIdentity.ts";
import { MOD_GATE_SQL, passesModGate, type ModGateRow } from "../modRole.ts";
import { encToken, decToken } from "../tokenCrypto.ts";
import { homeserverFetch } from "../homeserverFetch.ts";
import { isLocalHomeserverUrl } from "../homeserverTrust.ts";
import { getMatrixSession, RevokedSessionError, SignedOutSessionError, type MatrixSession } from "../matrixSession.ts";
import { createPushSender, PUSH_KINDS, MATRIX_KINDS, SKIPPED, type PushKind, type PushSettings, type Query } from "./pushSender.ts";
import { createPushDevices, type Device } from "./pushDevices.ts";
import { createHttpsTransport } from "./pushTarget.ts";
import { recordDelivery } from "../deliveries.ts";
import { createNtfyTransport } from "./ntfyTarget.ts";
import { createPushAddresses, getQuiet, setQuiet, setViewingPerson, ADDRESS_LABEL, type AddressView } from "./pushAddresses.ts";
import { quietInput, type Quiet } from "./quietHours.ts";
import { createMatrixPushers, mintPushkey, pushkeyHash } from "./matrixPusher.ts";
import { createMatrixGateway } from "./matrixGateway.ts";
import { isAnnouncementPost } from "../announce/announceServer.ts";
import { localFirst } from "./localFirst.ts";
import { vapidKeysFrom, keyFingerprint, type VapidKeys } from "./webPush.ts";

/** The owner's additions to the browsers' push services (pushTarget.ts PUSH_HOSTS). */
const extraHosts = () => instanceList("push.extraHosts");

const query: Query = (sql, params) => pool.query(sql, params as unknown[]) as unknown as ReturnType<Query>;

// The key pair is derived once per stored value (it changes only when the key does).
let derived: { d: string; keys: VapidKeys | null; error: string | null } | null = null;
function pushKey(): { keys: VapidKeys | null; error: string | null } {
  const r = instanceResolve("push.vapidKey");
  if (r.error) return { keys: null, error: String(r.error) };
  const d = typeof r.value === "string" ? r.value : "";
  if (!d) return { keys: null, error: null };
  if (derived?.d !== d) {
    try { derived = { d, keys: vapidKeysFrom(d), error: null }; } catch (e) { derived = { d, keys: null, error: e instanceof Error ? e.message : "not a push key" }; }
  }
  return { keys: derived.keys, error: derived.error };
}

function pushSettings(): PushSettings {
  return {
    on: instanceBool("modules.push"), keys: pushKey().keys, subject: installValue("site.origin"), site: siteName(), icon: siteIcon("icon-192.png"),
    ownAddress: instanceBool("push.ownAddress"),
  };
}

/** The send to a person's own ntfy address: the address rule, its deadline and cap (ntfyTarget.ts). */
const ntfy = createNtfyTransport();

const HOLDER = Symbol.for("blackbranch.pushSender");
type Holder = { [HOLDER]?: ReturnType<typeof createPushSender> };
function sender() {
  const g = globalThis as Holder;
  g[HOLDER] ??= createPushSender({
    query, settings: pushSettings, facts: goLiveFacts, streamLive: streamLiveNow, transport: createHttpsTransport({ extraHosts }),
    addressTransport: ntfy, openToken: (t) => decToken(t),
    linked: (canonical) => linkedMatrixIds(canonical, (sql, p) => pool.query(sql, p) as never),
    record: recordDelivery,
  });
  return g[HOLDER];
}

/** instrumentation.ts: the poll runs for the life of the process (a tick does nothing while off). */
export function startPush() {
  sender().start();
}

const devices = createPushDevices(query, extraHosts);
const addresses = createPushAddresses({
  query, transport: ntfy, seal: (t) => encToken(t), open: (t) => decToken(t),
  settings: () => { const s = pushSettings(); return { on: s.on && !!s.ownAddress, site: s.site, icon: s.icon, origin: s.subject }; },
});
const pushers = createMatrixPushers({ fetch: (url, init) => homeserverFetch(url, init) });

/** Where the homeserver calls for a DM or a mention: the site's own PUBLIC address, always — the
 *  homeserver's default IP blocklist lets it through, and a private address would need Synapse's
 *  ip_range_whitelist, which is global (every pusher anyone registers, and federation). The path is
 *  the spec's; Synapse refuses any other. */
const GATEWAY_PATH = "/_matrix/push/v1/notify";
function gatewayUrl(): string {
  return `${installValue("site.origin").replace(/\/+$/, "")}${GATEWAY_PATH}`;
}

const gateway = createMatrixGateway({
  query,
  sender: { takeMatrix: (m) => sender().takeMatrix(m), kick: () => sender().kick() },
  settings: () => { const s = pushSettings(); return { on: s.on, ready: !!s.keys, site: s.site, icon: s.icon }; },
  isAnnouncement: (e) => isAnnouncementPost(e),
});

/** The gateway route (app/%5Fmatrix/push/v1/notify). */
export function matrixGatewayCall(text: string | null) {
  return gateway.handle(text);
}

const isMod = (matrixId: string) =>
  pool.query<ModGateRow>(MOD_GATE_SQL, [matrixId]).then((r) => passesModGate(r.rows[0])).catch(() => false);

/** DMs and mentions come from this site's own homeserver: an account signed in from another
 *  server is not offered them (its pushers would be another server's to keep). */
const ownServer = (homeserver: string) => isLocalHomeserverUrl(homeserver);

/** The kinds a person may switch on this site now. */
async function offeredKinds(matrixId: string, session: MatrixSession | null): Promise<{ id: PushKind; label: string }[]> {
  const mod = await isMod(matrixId);
  return PUSH_KINDS.filter((k) => {
    if (k.id === "announcement") return instanceBool("modules.announce");
    if (MATRIX_KINDS.includes(k.id)) return !!session && ownServer(session.homeserver);
    if (k.id === "report") return mod;
    return true;
  });
}

/** The caller's Matrix session (it may refresh the token). A session that ENDED here is thrown on:
 *  the route answers its 401 (pushRoute.ts) — "revoked" is the one answer that tells the browser to
 *  wipe this device's store, and swallowing it would leave every later request "signed_out". Only a
 *  transient failure reads as "no session". */
const mySession = () => getMatrixSession().catch((e: unknown) => {
  if (e instanceof RevokedSessionError || e instanceof SignedOutSessionError) throw e;
  return null;
});

export type PushView = {
  /** off = the module is switched off; nokey = no usable push key yet; ready. */
  state: "off" | "nokey" | "ready";
  /** The site's public key (what the browser subscribes with), when ready. */
  publicKey: string | null;
  kinds: { id: PushKind; label: string }[];
  devices: Device[];
  /** The person's quiet hours (all their devices and addresses); null = off. */
  quiet: Quiet | null;
  /** The owner allows sending to a person's own push address (push.ownAddress). */
  ownAddress: boolean;
  addresses: AddressView[];
};

/** The card's view for one signed-in person. */
export async function pushStatus(matrixId: string): Promise<PushView> {
  const s = pushSettings();
  const state = !s.on ? "off" : !s.keys ? "nokey" : "ready";
  const session = await mySession();
  return {
    state, publicKey: state === "ready" ? s.keys!.publicKey : null, kinds: await offeredKinds(matrixId, session), devices: await devices.list(matrixId),
    quiet: await getQuiet(query, matrixId), ownAddress: s.on && !!s.ownAddress, addresses: await addresses.list(matrixId),
  };
}

const MATRIX_SET = new Set<string>(MATRIX_KINDS);
const hasMatrix = (kinds: unknown) => Array.isArray(kinds) && kinds.some((k) => MATRIX_SET.has(String(k)));

/** Remove a device's pusher with the caller's own token (any device of the account may). Best
 *  effort: a pusher left behind is answered `rejected` by the gateway on its next call and dropped. */
async function dropPusher(row: Record<string, unknown>, session: MatrixSession | null) {
  const key = decToken(row.matrix_pushkey as string | null);
  if (!key || !session) return;
  const r = await pushers.remove(session, key);
  if (!r.ok) console.warn("[push] a pusher could not be removed now; the gateway refuses it on its next call");
}

/** Set this device's pusher from the caller's session: a new pushkey whenever the device it was set
 *  from is not this sign-in's (Synapse keeps a pusher tied to the device that first set it). */
async function placePusher(row: Record<string, unknown>, session: MatrixSession):
  Promise<{ ok: true; matrix: { pushkey: string; hash: string; device: string } } | { ok: false; error: string }> {
  const old = decToken(row.matrix_pushkey as string | null);
  const pushkey = old && row.pusher_device === session.deviceId ? old : mintPushkey();
  const r = await pushers.set(session, { pushkey, url: gatewayUrl(), appName: siteName(), deviceName: String(row.label ?? "A browser") });
  if (!r.ok) return r;
  if (old && old !== pushkey) await pushers.remove(session, old).catch(() => undefined);
  const enc = encToken(pushkey);
  if (!enc) return { ok: false, error: "the site can't keep this setting right now: try again later" };
  return { ok: true, matrix: { pushkey: enc, hash: pushkeyHash(pushkey), device: session.deviceId } };
}

/** How long "these rooms are on screen" lasts without the page saying it again. */
const VIEWING_MS = 90_000;

/** The card's actions. The account and its session come from the caller's session, never the body. */
export async function pushAction(who: { matrixId: string; sessionId: string }, body: Record<string, unknown>, userAgent: string | null): Promise<{ status: number; body: unknown }> {
  if (body.action === "viewing") {
    const until = new Date(Date.now() + VIEWING_MS);
    const r = await devices.setViewing(who, body.rooms, until);
    // The person's own addresses skip a room on screen in ANY of their browsers. An empty report
    // from one browser does not clear another's: it lapses on its own after VIEWING_MS.
    if (r.ok && Array.isArray(body.rooms) && body.rooms.length) await setViewingPerson(query, who.matrixId, body.rooms as string[], until);
    return r.ok ? { status: 200, body: { ok: true } } : { status: r.status, body: { error: r.error } };
  }
  if (body.action === "quiet") {
    const q = quietInput(body);
    if (!q.ok) return { status: 400, body: { error: q.error } };
    await setQuiet(query, who.matrixId, q.quiet, Date.now());
    return { status: 200, body: { quiet: q.quiet } };
  }
  if (typeof body.action === "string" && body.action.startsWith("address-")) return addressAction(who, body);
  if (body.action === "stop") {
    const row = await devices.row(who.matrixId, body.id);
    const r = await localFirst(row?.matrix_pushkey ? mySession : async () => null, (s) => dropPusher(row!, s), () => devices.stop(who.matrixId, body.id));
    return r.ok ? { status: 200, body: { ok: true } } : { status: r.status, body: { error: r.error } };
  }
  if (body.action === "kinds") {
    const row = await devices.row(who.matrixId, body.id);
    if (!row) return { status: 404, body: { error: "that device no longer gets notifications" } };
    const session = await mySession();
    const offered = new Set((await offeredKinds(who.matrixId, session)).map((k) => k.id));
    const asked = Array.isArray(body.kinds) ? body.kinds : null;
    const had = new Set((row.kinds as string[]) ?? []);
    // A kind no longer offered (a moderator no more, another server) can be switched off, never on.
    if (!asked || asked.some((k) => typeof k !== "string" || (!offered.has(k as PushKind) && !had.has(k)))) {
      return { status: 400, body: { error: "unknown notification kind" } };
    }
    let matrix: { pushkey: string; hash: string; device: string } | null | undefined;
    const here = row.session_id === who.sessionId && !!session && session.sessionId === who.sessionId;
    if (hasMatrix(asked) && (!row.matrix_pushkey || (here && row.pusher_device !== session?.deviceId))) {
      // The pusher belongs to the device's own sign-in: switched on there, not from another device.
      if (!here) {
        return { status: 409, body: { error: "turn this on from that device itself" } };
      }
      const p = await placePusher(row, session!);
      if (!p.ok) return { status: 502, body: { error: p.error } };
      matrix = p.matrix;
    } else if (!hasMatrix(asked) && row.matrix_pushkey) {
      await dropPusher(row, session);
      matrix = null;
    }
    const r = await devices.setKinds(who.matrixId, body.id, asked, matrix);
    return r.ok ? { status: 200, body: { device: r.device } } : { status: r.status, body: { error: r.error } };
  }
  if (body.action === "ensure") {
    // The page, now and then: this sign-in's devices that take a DM or a mention still have their
    // pusher, set from this sign-in's Matrix device (a re-sign-in can bring a new one).
    const rows = (await devices.forSession(who.matrixId, who.sessionId)).filter((r) => hasMatrix(r.kinds));
    // The person's own addresses whose pusher this sign-in set, or whose sign-in ended.
    const own = (await query(`SELECT * FROM site.push_addresses WHERE matrix_id = $1 AND state = 'on' AND kinds && ARRAY['dm', 'mention']::text[]
                                AND (pusher_session = $2 OR pusher_session IS NULL)`, [who.matrixId, who.sessionId])).rows;
    if (!rows.length && !own.length) return { status: 200, body: { ok: true, pushers: 0 } };
    const session = await mySession();
    if (!session || session.sessionId !== who.sessionId || !ownServer(session.homeserver)) return { status: 200, body: { ok: true, pushers: 0 } };
    const listed = await pushers.list(session);
    if (!listed) return { status: 502, body: { error: "the site couldn't reach your account's server: try again in a minute" } };
    let placed = 0;
    for (const row of rows) {
      const key = decToken(row.matrix_pushkey as string | null);
      if (key && listed.has(key) && row.pusher_device === session.deviceId) continue;
      const p = await placePusher(key && listed.has(key) ? row : { ...row, matrix_pushkey: null }, session);
      if (!p.ok) return { status: 502, body: { error: p.error } };
      await devices.setKinds(who.matrixId, String(row.id), row.kinds, p.matrix);
      placed++;
    }
    for (const row of own) {
      const key = decToken(row.matrix_pushkey as string | null);
      if (key && listed.has(key) && row.pusher_device === session.deviceId) continue;
      const p = await placePusher({ ...row, label: ADDRESS_LABEL, ...(key && listed.has(key) ? {} : { matrix_pushkey: null }) }, session);
      if (!p.ok) return { status: 502, body: { error: p.error } };
      await addresses.setKinds(who.matrixId, String(row.id), row.kinds, { ...p.matrix, session: who.sessionId });
      placed++;
    }
    return { status: 200, body: { ok: true, pushers: placed } };
  }
  if (body.action === "subscribe") {
    const s = pushSettings();
    if (!s.on) return { status: 409, body: { error: "notifications are switched off on this site" } };
    if (!s.keys) return { status: 503, body: { error: "the site cannot send notifications yet: try again in a minute" } };
    // Turning on again on a browser that had a pusher: that pusher ends with the old setting.
    const endpoint = (body.subscription as { endpoint?: unknown } | undefined)?.endpoint;
    const old = typeof endpoint === "string"
      ? (await query(`SELECT * FROM site.push_subscriptions WHERE endpoint = $1 AND matrix_id = $2 AND matrix_pushkey IS NOT NULL`, [endpoint, who.matrixId])).rows[0]
      : undefined;
    const keys = s.keys;
    const r = await localFirst(old ? mySession : async () => null, (m) => dropPusher(old!, m), () => devices.subscribe(who, body, keys.publicKey, userAgent));
    return r.ok ? { status: 200, body: { device: r.device } } : { status: r.status, body: { error: r.error } };
  }
  if (body.action === "renew") {
    const s = pushSettings();
    if (!s.on || !s.keys) return { status: 409, body: { error: "notifications are not available on this site" } };
    const r = await devices.renew(who, body, s.keys.publicKey);
    return r.ok ? { status: 200, body: { renewed: r.renewed } } : { status: r.status, body: { error: r.error } };
  }
  return { status: 400, body: { error: "unknown action" } };
}

/** The card's own-address actions: add (sends the test with its code), test, confirm, kinds, stop. */
async function addressAction(who: { matrixId: string; sessionId: string }, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const answer = <T extends { ok: boolean }>(r: T | { ok: false; status: number; error: string }, ok: (x: T) => unknown) =>
    r.ok ? { status: 200, body: ok(r as T) } : { status: (r as { status: number }).status, body: { error: (r as { error: string }).error } };
  if (body.action === "address-add") {
    const r = await addresses.add(who, { url: body.url, token: body.token });
    return answer(r, (x) => ({ address: x.address, sent: x.sent, error: x.error }));
  }
  if (body.action === "address-test") return answer(await addresses.test(who, body.id), (x) => ({ address: x.address, sent: true }));
  if (body.action === "address-confirm") return answer(await addresses.confirm(who, body.id, body.code), (x) => ({ address: x.address }));
  if (body.action === "address-stop") {
    const row = await addresses.row(who.matrixId, body.id);
    const r = await localFirst(row?.matrix_pushkey ? mySession : async () => null, (m) => dropPusher(row!, m), () => addresses.stop(who.matrixId, body.id));
    return answer(r, () => ({ ok: true }));
  }
  if (body.action === "address-kinds") {
    const row = await addresses.row(who.matrixId, body.id);
    if (!row) return { status: 404, body: { error: "that address is no longer on your account" } };
    const session = await mySession();
    const offered = new Set((await offeredKinds(who.matrixId, session)).map((k) => k.id));
    const asked = Array.isArray(body.kinds) ? body.kinds : null;
    const had = new Set((row.kinds as string[]) ?? []);
    if (!asked || asked.some((k) => typeof k !== "string" || (!offered.has(k as PushKind) && !had.has(k)))) {
      return { status: 400, body: { error: "unknown notification kind" } };
    }
    let matrix: { pushkey: string; hash: string; device: string; session: string } | null | undefined;
    if (hasMatrix(asked) && !row.matrix_pushkey) {
      // Set from this sign-in; if it ends, the next sign-in that opens the page sets it again (ensure).
      if (!session || session.sessionId !== who.sessionId || !ownServer(session.homeserver)) {
        return { status: 502, body: { error: "the site couldn't reach your account's server: try again in a minute" } };
      }
      const p = await placePusher({ ...row, label: ADDRESS_LABEL }, session);
      if (!p.ok) return { status: 502, body: { error: p.error } };
      matrix = { ...p.matrix, session: who.sessionId };
    } else if (!hasMatrix(asked) && row.matrix_pushkey) {
      await dropPusher(row, session);
      matrix = null;
    }
    return answer(await addresses.setKinds(who.matrixId, body.id, asked, matrix), (x) => ({ address: x.address }));
  }
  return { status: 400, body: { error: "unknown action" } };
}

/** The Doctor's facts: never the key, never an endpoint. */
export async function pushFacts(): Promise<Record<string, unknown>> {
  const on = instanceBool("modules.push");
  const k = pushKey();
  const base = { on, keySet: !!k.keys, keyError: k.error, keyId: k.keys ? keyFingerprint(k.keys.publicKey) : null };
  if (!on || !k.keys) return base;
  const [count, last] = await Promise.all([
    pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM site.push_subscriptions WHERE server_key = $1`, [k.keys.publicKey]).then((r) => r.rows[0]?.n ?? 0).catch(() => null),
    pool.query<{ status: string; last_error: string | null; done_at: Date }>(
      `SELECT status, last_error, done_at FROM site.push_deliveries WHERE status <> 'pending' AND NOT (COALESCE(last_error, '') = ANY($1::text[])) ORDER BY done_at DESC NULLS LAST LIMIT 1`, [[...SKIPPED]])
      .then((r) => (r.rows[0] ? { status: r.rows[0].status, error: r.rows[0].last_error, at: r.rows[0].done_at?.toISOString() ?? null } : null)).catch(() => null),
  ]);
  return { ...base, devices: count, last };
}
