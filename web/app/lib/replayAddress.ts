// A past stream's address: the main page with `?stream=<id>`, and `&t=<seconds>` on a link copied
// at a moment. The main page reads both on its server render; the old page's address,
// /streams/<id>, is sent there (proxy.ts). Pure.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { parseStreamTime } from "./pastStreamTimeline.ts";

const OLD = /^\/streams\/([^/]+)\/?$/;

/** Where /streams/<id>[?t=…] goes now: "/?stream=<id>[&t=…]", or null for any other path. */
export function oldStreamAddress(path: string, t: string | null): string | null {
  const m = OLD.exec(path);
  if (!m) return null;
  let id = m[1]!;
  try { id = decodeURIComponent(id); } catch { /* kept as written */ }
  const q = new URLSearchParams({ stream: id });
  if (t) q.set("t", t);
  return `/?${q.toString()}`;
}

/** The stream and moment a main-page address asks for, or null. */
export function readReplayAddress(q: { stream?: string | string[]; t?: string | string[] }): { streamId: string; t: number | null } | null {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const streamId = one(q.stream)?.trim();
  return streamId ? { streamId, t: parseStreamTime(one(q.t)) } : null;
}

/** The address bar while the player is on `streamId` (null = not on a past stream): the page's own
 *  path with `stream` set or taken out; `t` is a copied link's alone and never stays. */
export function addressFor(href: string, streamId: string | null): string {
  const u = new URL(href);
  u.searchParams.delete("t");
  if (streamId) u.searchParams.set("stream", streamId);
  else u.searchParams.delete("stream");
  return `${u.pathname}${u.search}${u.hash}`;
}
