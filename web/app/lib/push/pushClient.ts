// Notifications on this device — the browser's half. The browser asks the person's permission only
// from `turnOnHere`, which only a button press calls: never on page load, never twice unasked.
// `cardState` is pure: what the Notifications card shows, from the site's answer and this browser.

import type { Device as DeviceView } from "./pushDevices.ts";
import type { PushView } from "./pushServer.ts";
import { reportSessionEnd } from "../sessionEndSignal.ts";

/** /api/push, every call (no body = GET). An answer saying the Matrix session ENDED goes to the
 *  site's one handler for it (sessionEndSignal.ts → MatrixClientContext): a confirmed revoke wipes
 *  only this device's store, any other end signs out and keeps it. The caller still gets the
 *  response (null = no answer at all). */
export async function pushApi(body?: unknown, opts: { keepalive?: boolean } = {}): Promise<Response | null> {
  const res = await (body === undefined
    ? fetch("/api/push", { cache: "no-store" })
    : fetch("/api/push", {
      method: "POST", credentials: "same-origin", keepalive: opts.keepalive,
      headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).catch(() => null);
  if (res?.status === 401) reportSessionEnd(401, await res.clone().json().catch(() => null));
  return res;
}

/** What this browser can do. */
export type Support = "ok" | "ios-install" | "unsupported" | "denied";

export type BrowserFacts = { serviceWorker: boolean; pushManager: boolean; notification: boolean; ios: boolean; standalone: boolean; permission: string | null };

/** Read from the real browser. */
export function browserFacts(): BrowserFacts {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const ua = nav?.userAgent ?? "";
  // iPadOS reports a Mac; a Mac has no touch points.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1);
  const standalone = typeof window !== "undefined"
    && (window.matchMedia?.("(display-mode: standalone)").matches || (nav as { standalone?: boolean } | null)?.standalone === true);
  return {
    serviceWorker: !!nav && "serviceWorker" in nav,
    pushManager: typeof window !== "undefined" && "PushManager" in window,
    notification: typeof Notification !== "undefined",
    ios, standalone: !!standalone,
    permission: typeof Notification !== "undefined" ? Notification.permission : null,
  };
}

export function supportOf(f: BrowserFacts): Support {
  // An iPhone shows notifications only for a site added to the Home Screen and opened from there.
  if (f.ios && !f.standalone) return "ios-install";
  if (!f.serviceWorker || !f.pushManager || !f.notification) return "unsupported";
  if (f.permission === "denied") return "denied";
  return "ok";
}

/** This browser's subscription, as the card compares it: its endpoint's handle and its key. */
export type LocalSub = { key: string; serverKey: string | null } | null;

export type CardState =
  | { kind: "off" } | { kind: "unavailable" } | { kind: "ios-install" } | { kind: "unsupported" } | { kind: "denied" }
  | { kind: "ready" }
  /** The browser still has a subscription the site no longer takes (a new site key, or stopped elsewhere). */
  | { kind: "stopped" }
  | { kind: "on"; device: DeviceView };

export function cardState(view: PushView, support: Support, local: LocalSub): CardState {
  if (view.state === "off") return { kind: "off" };
  if (view.state === "nokey") return { kind: "unavailable" };
  if (support !== "ok") return { kind: support };
  if (!local) return { kind: "ready" };
  const device = view.devices.find((d) => d.key === local.key);
  if (device && local.serverKey === view.publicKey) return { kind: "on", device };
  return { kind: "stopped" };
}

const b64u = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64u = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

/** The endpoint's handle, as the site computes it (pushDevices.ts endpointKey). */
async function endpointKeyOf(endpoint: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return b64u(d).slice(0, 16);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.ready;
}

/** This browser's subscription now, or null. */
export async function localSubscription(): Promise<{ sub: PushSubscription; local: NonNullable<LocalSub> } | null> {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return null;
  const k = sub.options?.applicationServerKey;
  return { sub, local: { key: await endpointKeyOf(sub.endpoint), serverKey: k ? b64u(k) : null } };
}

/** The button: ask once, then subscribe with the site's key (a subscription under another key is
 *  ended first — it can never receive again). → the subscription to hand the site, or why not. */
export async function turnOnHere(publicKey: string): Promise<{ ok: true; subscription: PushSubscriptionJSON } | { ok: false; reason: "denied" | "dismissed" | "failed" }> {
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission === "denied") return { ok: false, reason: "denied" };
  if (permission !== "granted") return { ok: false, reason: "dismissed" };
  try {
    const reg = await registration();
    const old = await reg.pushManager.getSubscription();
    const oldKey = old?.options?.applicationServerKey;
    if (old && (!oldKey || b64u(oldKey) !== publicKey)) await old.unsubscribe().catch(() => false);
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey) });
    return { ok: true, subscription: sub.toJSON() };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** Stop on this device: the browser's subscription ends too, so nothing can arrive here. */
export async function turnOffHere(): Promise<void> {
  const sub = await (await registration()).pushManager.getSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => false);
}
