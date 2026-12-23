// Admin Panel → Platforms → PeerTube, server side: stream-api's /peertube routes (stream-api/peertube.js)
// read and driven for an admin. SERVER ONLY. stream-api keeps the sign-in; this file forwards the one
// connect (the password passes through once, never stored here), adds the site's own domain as the
// one place recordings may be embedded, and turns "the module is off" (its routes are not mounted:
// 404) into a state.

import { streamApiFetch } from "./streamApi.ts";
import { installValue } from "./installValues.ts";

export type PeerTubeStatus = {
  /** restrictEmbeds: the `platform.peertube.restrictEmbeds` switch; off, the embeds are not judged.
   *  embedsRestricted: null = PeerTube did not say for one of the recent recordings. */
  reachable: boolean; signedIn: boolean; account: string | null; channelFound: boolean; restrictEmbeds: boolean; embedsRestricted: boolean | null;
};
export type PeerTubeView = { on: false } | ({ on: true } & PeerTubeStatus) | { on: true; error: string };

const UNREACHABLE = "chat service unreachable";

/** Status reads every recording's embed setting from PeerTube: longer than the default deadline. */
const SLOW_MS = 60_000;

export async function peertubeStatus(): Promise<PeerTubeView> {
  let res: Response;
  try { res = await streamApiFetch("/peertube/status", { cache: "no-store" }, SLOW_MS); } catch {
    return { on: true, error: UNREACHABLE };
  }
  if (res.status === 404) return { on: false };
  const b = (await res.json().catch(() => null)) as Partial<PeerTubeStatus> | null;
  if (!res.ok || !b || typeof b.reachable !== "boolean") return { on: true, error: `the chat service answered ${res.status}` };
  return {
    on: true, reachable: b.reachable, signedIn: b.signedIn === true, account: typeof b.account === "string" ? b.account : null,
    channelFound: b.channelFound === true, restrictEmbeds: b.restrictEmbeds !== false, embedsRestricted: typeof b.embedsRestricted === "boolean" ? b.embedsRestricted : null,
  };
}

/** The site's own host: the one domain a recording may be embedded on. */
function siteHost(): string | null {
  try { return new URL(installValue("site.origin")).hostname.toLowerCase() || null; } catch { return null; }
}

async function forward(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  try {
    const res = await streamApiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, SLOW_MS);
    if (res.status === 404) return { status: 409, body: { error: "PeerTube is off" } };
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 502, body: { error: UNREACHABLE } };
  }
}

/** Sign in once: { username, password }. Only those two fields go on, with the site's domain. */
export function peertubeConnect(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password) return Promise.resolve({ status: 400, body: { error: "username and password required" } });
  return forward("/peertube/connect", { username, password, embedDomain: siteHost() });
}

export function peertubeDisconnect(): Promise<{ status: number; body: unknown }> {
  return forward("/peertube/disconnect", {});
}
