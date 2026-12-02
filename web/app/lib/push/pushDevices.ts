// A person's devices that get notifications: turn on (or again), choose kinds, stop, list. Each
// device is bound to the sign-in it was turned on in (site.user_sessions — signing out there ends
// it), and is only ever read or changed by its own account: the account id and session come from
// the server's session, never from the request. Refusals are words for the card. Pure over `query`.

import { createHash } from "node:crypto";
import { endpointShape } from "./pushTarget.ts";
import { PUSH_KINDS, DEFAULT_KINDS, type PushKind, type Query } from "./pushSender.ts";

/** The most devices one account keeps; turning on one more ends the one used longest ago.
 *  @test-only exported so the database test fills to it; subscribe is its caller. */
export const MAX_DEVICES = 20;
const B64U = /^[A-Za-z0-9_-]+$/;
/** A Matrix room id: `!` then printable characters, ≤ 255 (the spec's limit). */
export const ROOM_ID = /^![\x21-\x7e]{1,254}$/;
/** The most rooms one device reports on screen at once (the Community view and a few DM windows). */
const MAX_VIEWING = 8;

export type Device = { id: string; label: string; kinds: PushKind[]; createdAt: string; lastSuccessAt: string | null; lastError: string | null; key: string };

/** The handle a card matches its own subscription by: a short hash of the endpoint (the endpoint
 *  itself is a capability to push to that browser and never goes back out).
 *  @test-only exported so the test holds the card's handle to it; view() is its caller. */
export function endpointKey(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("base64url").slice(0, 16);
}

/** A label the person can recognise: the browser and the system, from the user agent at turn-on.
 *  @test-only exported so the test reads its words; subscribe is its caller. */
export function deviceLabel(ua: string | null | undefined): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android"
    : /Windows/.test(s) ? "Windows" : /Mac OS X|Macintosh/.test(s) ? "Mac" : /CrOS/.test(s) ? "ChromeOS" : /Linux/.test(s) ? "Linux" : null;
  const browser = /Edg(A|iOS)?\//.test(s) ? "Edge" : /OPR\/|Opera/.test(s) ? "Opera" : /SamsungBrowser/.test(s) ? "Samsung Internet"
    : /Firefox\/|FxiOS/.test(s) ? "Firefox" : /Chrome\/|CriOS/.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "A browser";
}

const kindsOf = (v: unknown): PushKind[] | null => {
  if (!Array.isArray(v)) return null;
  const known = new Set(PUSH_KINDS.map((k) => k.id));
  if (!v.every((k) => typeof k === "string" && known.has(k as PushKind))) return null;
  return PUSH_KINDS.map((k) => k.id).filter((k) => v.includes(k));
};

type Who = { matrixId: string; sessionId: string };
type Refusal = { ok: false; status: number; error: string };

/** `extraHosts`: the owner's additions to the push-service list (`push.extraHosts`). */
export function createPushDevices(query: Query, extraHosts: () => readonly string[] = () => []) {
  /** Turn on (or again) on this device. `serverKey` is the key the browser subscribed with: one
   *  that is not the site's current key could never receive, so it is refused. */
  async function subscribe(who: Who, body: { subscription?: unknown; serverKey?: unknown; kinds?: unknown }, currentKey: string, userAgent: string | null):
    Promise<{ ok: true; device: Device } | Refusal> {
    const sub = (body.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    const shape = endpointShape(sub.endpoint, extraHosts());
    if (!shape.ok) return { ok: false, status: 400, error: shape.error };
    const p256dh = sub.keys?.p256dh, auth = sub.keys?.auth;
    if (typeof p256dh !== "string" || !B64U.test(p256dh) || Buffer.from(p256dh, "base64url").length !== 65) return { ok: false, status: 400, error: "the browser's key is not one the site can use" };
    if (typeof auth !== "string" || !B64U.test(auth) || Buffer.from(auth, "base64url").length !== 16) return { ok: false, status: 400, error: "the browser's key is not one the site can use" };
    if (body.serverKey !== currentKey) return { ok: false, status: 409, error: "the site's notification key changed: reload the page and turn notifications on again" };
    // Turning on takes only the kinds that need nothing more; a direct message, a mention and a
    // report are switched on afterwards, each on its own (setKinds via pushServer).
    const asked = body.kinds === undefined ? [...DEFAULT_KINDS] : kindsOf(body.kinds);
    if (!asked) return { ok: false, status: 400, error: "unknown notification kind" };
    const kinds = asked.filter((k) => DEFAULT_KINDS.includes(k));
    // An endpoint already on file is taken over only by its own account, or by a caller who presents
    // the SAME browser keys (p256dh + auth): proof it holds that browser's subscription — another
    // account signing in on the same browser. Knowing someone's endpoint URL alone moves nothing.
    const { rows } = await query(
      `INSERT INTO site.push_subscriptions (matrix_id, session_id, endpoint, p256dh, auth, server_key, kinds, label)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8)
       ON CONFLICT (endpoint) DO UPDATE SET matrix_id = EXCLUDED.matrix_id, session_id = EXCLUDED.session_id,
         p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, server_key = EXCLUDED.server_key, kinds = EXCLUDED.kinds,
         label = EXCLUDED.label, created_at = now(), last_success_at = NULL, last_failure_at = NULL, last_error = NULL,
         matrix_pushkey = NULL, matrix_pushkey_hash = NULL, pusher_device = NULL, viewing_rooms = NULL, viewing_until = NULL
       WHERE site.push_subscriptions.matrix_id = EXCLUDED.matrix_id
          OR (site.push_subscriptions.p256dh = EXCLUDED.p256dh AND site.push_subscriptions.auth = EXCLUDED.auth)
       RETURNING *`,
      [who.matrixId, who.sessionId, shape.url.toString(), p256dh, auth, currentKey, kinds, deviceLabel(userAgent).slice(0, 80)]);
    if (!rows[0]) return { ok: false, status: 409, error: "this browser's notifications belong to another account: turn them off there first, or reload and try again" };
    // Beyond MAX_DEVICES, the ones that have gone longest without a notification go first.
    await query(
      `DELETE FROM site.push_subscriptions WHERE id IN (
         SELECT id FROM site.push_subscriptions WHERE matrix_id = $1
          ORDER BY COALESCE(last_success_at, created_at) DESC, id DESC OFFSET $2)`, [who.matrixId, MAX_DEVICES]);
    return { ok: true, device: view(rows[0]!) };
  }

  /** The browser replaced its subscription (the service worker's pushsubscriptionchange): the row
   *  for the OLD endpoint, if this account still has it, takes the new one. A device that was
   *  stopped has no row and is not turned back on. */
  async function renew(who: Who, body: { oldEndpoint?: unknown; subscription?: unknown }, currentKey: string): Promise<{ ok: true; renewed: boolean } | Refusal> {
    if (typeof body.oldEndpoint !== "string") return { ok: false, status: 400, error: "which subscription?" };
    const sub = (body.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    const shape = endpointShape(sub.endpoint, extraHosts());
    if (!shape.ok) return { ok: false, status: 400, error: shape.error };
    const p256dh = sub.keys?.p256dh, auth = sub.keys?.auth;
    if (typeof p256dh !== "string" || !B64U.test(p256dh) || Buffer.from(p256dh, "base64url").length !== 65
      || typeof auth !== "string" || !B64U.test(auth) || Buffer.from(auth, "base64url").length !== 16) return { ok: false, status: 400, error: "the browser's key is not one the site can use" };
    const r = await query(
      `UPDATE site.push_subscriptions SET endpoint = $3, p256dh = $4, auth = $5, session_id = $6
        WHERE endpoint = $1 AND matrix_id = $2 AND server_key = $7
          AND NOT EXISTS (SELECT 1 FROM site.push_subscriptions o WHERE o.endpoint = $3)`,
      [body.oldEndpoint, who.matrixId, shape.url.toString(), p256dh, auth, who.sessionId, currentKey]);
    return { ok: true, renewed: (r.rowCount ?? 0) > 0 };
  }

  async function list(matrixId: string): Promise<Device[]> {
    const { rows } = await query(`SELECT * FROM site.push_subscriptions WHERE matrix_id = $1 ORDER BY created_at DESC, id DESC`, [matrixId]);
    return rows.map(view);
  }

  /** Choose the kinds one of THIS account's devices gets. */
  /** `matrix`: the device's pusher as it now is (a pushkey, encrypted, its hash and the Matrix device
   *  it was set from), null = none; undefined leaves it as it is. */
  async function setKinds(matrixId: string, id: unknown, kinds: unknown, matrix?: { pushkey: string; hash: string; device: string } | null):
    Promise<{ ok: true; device: Device } | Refusal> {
    const k = kindsOf(kinds);
    if (!k) return { ok: false, status: 400, error: "unknown notification kind" };
    if (typeof id !== "string" || !/^\d{1,18}$/.test(id)) return { ok: false, status: 400, error: "which device?" };
    const { rows } = matrix === undefined
      ? await query(`UPDATE site.push_subscriptions SET kinds = $3::text[] WHERE id = $1 AND matrix_id = $2 RETURNING *`, [id, matrixId, k])
      : await query(
        `UPDATE site.push_subscriptions SET kinds = $3::text[], matrix_pushkey = $4, matrix_pushkey_hash = $5, pusher_device = $6
          WHERE id = $1 AND matrix_id = $2 RETURNING *`,
        [id, matrixId, k, matrix?.pushkey ?? null, matrix?.hash ?? null, matrix?.device ?? null]);
    return rows[0] ? { ok: true, device: view(rows[0]) } : { ok: false, status: 404, error: "that device no longer gets notifications" };
  }

  /** One of THIS account's devices as stored (the server's own reads; never sent out). */
  async function row(matrixId: string, id: unknown): Promise<Record<string, unknown> | null> {
    if (typeof id !== "string" || !/^\d{1,18}$/.test(id)) return null;
    const { rows } = await query(`SELECT * FROM site.push_subscriptions WHERE id = $1 AND matrix_id = $2`, [id, matrixId]);
    return rows[0] ?? null;
  }

  /** The devices turned on in this sign-in (one browser: usually one). */
  async function forSession(matrixId: string, sessionId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await query(`SELECT * FROM site.push_subscriptions WHERE matrix_id = $1 AND session_id = $2`, [matrixId, sessionId]);
    return rows;
  }

  /** The rooms this sign-in's device has on screen now (none = []), until `until`. */
  async function setViewing(who: Who, rooms: unknown, until: Date): Promise<{ ok: true } | Refusal> {
    if (!Array.isArray(rooms) || rooms.length > MAX_VIEWING || !rooms.every((r) => typeof r === "string" && ROOM_ID.test(r))) {
      return { ok: false, status: 400, error: "which room?" };
    }
    const none = rooms.length === 0;
    await query(`UPDATE site.push_subscriptions SET viewing_rooms = $3::text[], viewing_until = $4 WHERE matrix_id = $1 AND session_id = $2`,
      [who.matrixId, who.sessionId, none ? null : [...new Set(rooms as string[])], none ? null : until]);
    return { ok: true };
  }

  /** Stop one of THIS account's devices (already gone is not an error). */
  async function stop(matrixId: string, id: unknown): Promise<{ ok: true } | Refusal> {
    if (typeof id !== "string" || !/^\d{1,18}$/.test(id)) return { ok: false, status: 400, error: "which device?" };
    await query(`DELETE FROM site.push_subscriptions WHERE id = $1 AND matrix_id = $2`, [id, matrixId]);
    return { ok: true };
  }

  return { subscribe, renew, list, setKinds, stop, row, forSession, setViewing };
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
function view(r: Record<string, unknown>): Device {
  return {
    id: String(r.id), label: String(r.label ?? "A browser"), kinds: (r.kinds as PushKind[]) ?? [],
    createdAt: iso(r.created_at) ?? "", lastSuccessAt: iso(r.last_success_at), lastError: (r.last_error as string | null) ?? null,
    key: endpointKey(String(r.endpoint)),
  };
}
