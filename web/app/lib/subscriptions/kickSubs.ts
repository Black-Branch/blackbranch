// Kick's subscription webhooks (docs.kick.com/events, read 2026-12-21): the check that a call is
// Kick's, what its three subscription events say, and this site's own event subscriptions at Kick.
// Kick has no list of subscribers to read and no event for a subscription's end, so a record here
// runs from an event to the end that event names.
import { createPublicKey, verify, type KeyObject } from "node:crypto";

const API = "https://api.kick.com/public/v1";

export type KickSubEvent = "channel.subscription.new" | "channel.subscription.renewal" | "channel.subscription.gifts";
/** @test-only exported so platformSubsLoop.test.ts asks for the same three; this file is its user. */
export const KICK_SUB_EVENTS: readonly KickSubEvent[] = ["channel.subscription.new", "channel.subscription.renewal", "channel.subscription.gifts"];

// ── The signature ───────────────────────────────────────────────────────────────────────────────

/** "unavailable" = Kick's key could not be read: nothing is known of the call, so Kick is asked to
 *  send it again. */
export type KickVerdict = "genuine" | "forged" | "unavailable";

/** Kick may change its key at any time, so it is read from Kick, kept, and read once more when a
 *  signature does not match — at most once a minute, so a stream of forged calls asks Kick nothing. */
const KEY_REREAD_MS = 60_000;

export function createKickVerifier(d: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
  const now = d.now ?? (() => Date.now());
  let key: KeyObject | null = null;
  let askedAt = -Infinity;
  let asking: Promise<boolean> | null = null;

  /** true = the key was read from Kick just now. */
  async function readKey(): Promise<boolean> {
    if (asking) return asking;
    if (now() - askedAt < KEY_REREAD_MS) return false;
    askedAt = now();
    asking = (async () => {
      try {
        const res = await (d.fetchImpl ?? fetch)(`${API}/public-key`, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
        if (!res.ok) return false;
        const pem = ((await res.json()) as { data?: { public_key?: unknown } } | null)?.data?.public_key;
        if (typeof pem !== "string") return false;
        const k = createPublicKey(pem);
        if (k.asymmetricKeyType !== "rsa") return false;
        key = k;
        return true;
      } catch { return false; }
    })().finally(() => { asking = null; });
    return asking;
  }

  return async function check(headers: Headers, rawBody: Uint8Array): Promise<KickVerdict> {
    const id = headers.get("kick-event-message-id") ?? "";
    const at = headers.get("kick-event-message-timestamp") ?? "";
    const signature = headers.get("kick-event-signature") ?? "";
    if (!id || id.length > 200 || !at || at.length > 64 || !/^[A-Za-z0-9+/]{100,2000}={0,2}$/.test(signature)) return "forged";
    const signed = Buffer.concat([Buffer.from(`${id}.${at}.`, "utf8"), rawBody]);
    const sig = Buffer.from(signature, "base64");
    // PKCS#1 v1.5 with SHA-256: Node's default padding for an RSA key.
    const matches = () => key !== null && verify("sha256", signed, key, sig);
    if (key === null && !(await readKey()) && key === null) return "unavailable";
    if (matches()) return "genuine";
    return (await readKey()) && matches() ? "genuine" : "forged";
  };
}

// ── What an event says ──────────────────────────────────────────────────────────────────────────

export type KickSubs = { broadcasterId: string; userIds: string[]; periodEnd: Date };

const userId = (u: unknown): string | null => {
  const id = (u as { user_id?: unknown } | null)?.user_id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? String(id) : null;
};
const date = (v: unknown): Date | null => {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
};
/** `months` calendar months on, the day held inside a shorter month (Jan 31 → Feb 28). */
function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

/** Who one event gives a subscription to and until when, or null when it says neither. The end is
 *  Kick's own `expires_at`; without one, the months paid for from when it was made. */
export function readKickEvent(type: string, body: unknown): KickSubs | null {
  if (!(KICK_SUB_EVENTS as readonly string[]).includes(type) || !body || typeof body !== "object") return null;
  const b = body as { broadcaster?: unknown; subscriber?: unknown; giftees?: unknown; duration?: unknown; created_at?: unknown; expires_at?: unknown };
  const broadcasterId = userId(b.broadcaster);
  const people = type === "channel.subscription.gifts" ? (Array.isArray(b.giftees) ? b.giftees : []) : [b.subscriber];
  const userIds = [...new Set(people.map(userId).filter((x): x is string => x !== null))];
  const made = date(b.created_at);
  const months = typeof b.duration === "number" && Number.isInteger(b.duration) && b.duration >= 1 && b.duration <= 60 ? b.duration : 1;
  const periodEnd = date(b.expires_at) ?? (made ? addMonths(made, months) : null);
  return broadcasterId && userIds.length && periodEnd ? { broadcasterId, userIds, periodEnd } : null;
}

// ── This site's event subscriptions at Kick ─────────────────────────────────────────────────────

type KickApp = { token: string; broadcasterId: string; fetchImpl?: typeof fetch };

async function call(a: KickApp, method: string, path: string, body?: unknown): Promise<Response> {
  const res = await (a.fetchImpl ?? fetch)(`${API}/events/subscriptions${path}`, {
    method,
    headers: { Authorization: `Bearer ${a.token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000), cache: "no-store",
  });
  if (!res.ok) throw new Error(`Kick answered ${res.status} (events)`);
  return res;
}

/** The subscription events this app is subscribed to on this channel. */
async function ours(a: KickApp): Promise<{ id: string; event: KickSubEvent }[]> {
  const j = (await (await call(a, "GET", `?broadcaster_user_id=${encodeURIComponent(a.broadcasterId)}`)).json()) as { data?: unknown } | null;
  if (!Array.isArray(j?.data)) throw new Error("unreadable Kick event list");
  return (j.data as { id?: unknown; event?: unknown; broadcaster_user_id?: unknown }[])
    .filter((s) => String(s.broadcaster_user_id) === a.broadcasterId && typeof s.id === "string" && (KICK_SUB_EVENTS as readonly unknown[]).includes(s.event))
    .map((s) => ({ id: s.id as string, event: s.event as KickSubEvent }));
}

/** Have Kick send the three subscription events, adding only what is missing. Throws when any of
 *  them is not there afterwards. */
export async function subscribeKick(a: KickApp): Promise<void> {
  const have = new Set((await ours(a)).map((s) => s.event));
  const missing = KICK_SUB_EVENTS.filter((e) => !have.has(e));
  if (!missing.length) return;
  const res = await call(a, "POST", "", { broadcaster_user_id: Number(a.broadcasterId), method: "webhook", events: missing.map((name) => ({ name, version: 1 })) });
  const j = (await res.json()) as { data?: { name?: unknown; subscription_id?: unknown; error?: unknown }[] } | null;
  const made = new Set((Array.isArray(j?.data) ? j.data : []).filter((x) => x.subscription_id && !x.error).map((x) => x.name));
  const failed = missing.filter((e) => !made.has(e));
  if (failed.length) throw new Error(`Kick did not take ${failed.join(", ")}`);
}

/** Take this site's subscription events off again (Kick no longer counts here). */
export async function unsubscribeKick(a: KickApp): Promise<void> {
  const mine = await ours(a);
  if (mine.length) await call(a, "DELETE", `?${mine.map((s) => `id=${encodeURIComponent(s.id)}`).join("&")}`);
}
