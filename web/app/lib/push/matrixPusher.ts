// A device's Matrix pusher: the homeserver's half of "a direct message" and "a mention in a room".
// Set, listed and removed with the PERSON'S OWN access token for their sign-in on this site (the
// existing server-side session, matrixSession.ts) — never a privileged token, never a new device.
// The homeserver then evaluates the person's own push rules (their mutes, mentions, DMs) and calls
// the site's push gateway (matrixGateway.ts) with the pushkey the site minted for that device.
// Spec: Matrix client-server API, "Push notifications" (POST /_matrix/client/v3/pushers/set,
// GET /_matrix/client/v3/pushers); Synapse ties a pusher to the device of the token that set it and
// removes it when that device is deleted (a sign-out).
//
// Every call carries one deadline over the whole exchange and reads at most a capped answer.
// Pure over the injected `fetch` (homeserverFetch in the product).

import { createHash, randomBytes } from "node:crypto";
import { readJsonCapped } from "../boundedBody.ts";

/** The app id every pusher this site sets carries (reverse-DNS, ≤ 64 characters by the spec). */
const PUSHER_APP_ID = "app.blackbranch.webpush";
const DEADLINE_MS = 10_000;
const ANSWER_MAX_BYTES = 64 * 1024;

export type MatrixFetch = (url: string, init: RequestInit & { timeoutMs?: number }) => Promise<Response>;
export type Who = { homeserver: string; accessToken: string };
export type PusherOutcome = { ok: true } | { ok: false; error: string };

/** A new pushkey: 32 random bytes, base64url (43 characters). Unguessable — the gateway trusts a
 *  call only as far as it carries one. */
export function mintPushkey(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database holds to find a device by its pushkey (the pushkey itself is stored encrypted). */
export function pushkeyHash(pushkey: string): string {
  return createHash("sha256").update(pushkey).digest("base64url");
}

/** The fixed words a person may see when a pusher call fails; the detail goes to the log only. */
const FAILED = "the site couldn't reach your account's server: try again in a minute";

export function createMatrixPushers(deps: { fetch: MatrixFetch; log?: Pick<Console, "warn"> }) {
  const log = deps.log ?? console;
  const call = async (w: Who, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown } | null> => {
    try {
      const res = await deps.fetch(`${w.homeserver.replace(/\/+$/, "")}/_matrix/client/v3${path}`, {
        method,
        headers: { Authorization: `Bearer ${w.accessToken}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        redirect: "manual",
        timeoutMs: DEADLINE_MS,
      });
      return { status: res.status, json: await readJsonCapped(res, ANSWER_MAX_BYTES) };
    } catch (e) {
      log.warn(`[push] pusher ${method} ${path} failed: ${e instanceof Error ? e.name : "error"}`);
      return null;
    }
  };

  /** Set (or update) this device's pusher. `url` is the site's gateway; the default (non
   *  event_id_only) format carries the sender's and the room's display names, which the gateway
   *  shows; any message content it carries is dropped there unread. */
  async function set(w: Who, p: { pushkey: string; url: string; appName: string; deviceName: string }): Promise<PusherOutcome> {
    const r = await call(w, "POST", "/pushers/set", {
      kind: "http", app_id: PUSHER_APP_ID, pushkey: p.pushkey,
      app_display_name: p.appName.slice(0, 80) || "Notifications", device_display_name: p.deviceName.slice(0, 80) || "A browser",
      lang: "en", data: { url: p.url }, append: false,
    });
    if (r && r.status >= 200 && r.status < 300) return { ok: true };
    if (r) log.warn(`[push] the homeserver refused a pusher (status ${r.status})`);
    return { ok: false, error: FAILED };
  }

  /** Remove this account's pusher with that pushkey (from any of its devices). Already gone is fine. */
  async function remove(w: Who, pushkey: string): Promise<PusherOutcome> {
    const r = await call(w, "POST", "/pushers/set", { kind: null, app_id: PUSHER_APP_ID, pushkey });
    if (r && ((r.status >= 200 && r.status < 300) || r.status === 404)) return { ok: true };
    return { ok: false, error: FAILED };
  }

  /** This account's pushers set by this site: pushkey → the device it is tied to (null = unknown).
   *  null when the homeserver could not be asked. */
  async function list(w: Who): Promise<Map<string, string | null> | null> {
    const r = await call(w, "GET", "/pushers");
    if (!r || r.status !== 200) return null;
    const out = new Map<string, string | null>();
    const pushers = (r.json as { pushers?: unknown } | null)?.pushers;
    if (!Array.isArray(pushers)) return null;
    for (const p of pushers as Record<string, unknown>[]) {
      if (p?.app_id !== PUSHER_APP_ID || typeof p.pushkey !== "string") continue;
      out.set(p.pushkey, typeof p.device_id === "string" ? p.device_id : typeof p["org.matrix.msc3881.device_id"] === "string" ? p["org.matrix.msc3881.device_id"] as string : null);
    }
    return out;
  }

  return { set, remove, list };
}
