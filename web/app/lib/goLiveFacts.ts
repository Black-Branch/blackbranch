// What the site knows the moment the stream goes live: the streamer's name, the platforms live now,
// the title they show, the site's link and name. Read by each feature that acts on the go-live event
// (the announcement, the notifications), each at its own first try. SERVER ONLY.

import { instanceString } from "./instanceConfigServer.ts";
import { installValue } from "./installValues.ts";
import { siteName } from "./siteName.ts";
import { streamApiFetch } from "./streamApi.ts";
import { livenessOf } from "./streamLiveness.ts";
import { platformRows } from "./streamPlatformsServer.ts";
import type { GoLiveFacts } from "./announce/announceText.ts";
import type { Platform } from "./platformLiveness.generated.mjs";

/** The platforms in the order the post names them, with the words it uses. */
const PLATFORM_LABELS: readonly [Platform, string][] = [["twitch", "Twitch"], ["youtube", "YouTube"], ["kick", "Kick"], ["streamplace", "Streamplace"]];

/** stream-api's /stream/current, or null when it cannot be read. */
async function streamCurrent(): Promise<Record<string, unknown> | null> {
  try {
    const res = await streamApiFetch("/stream/current", { cache: "no-store" });
    return res.ok ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
  } catch { return null; }
}

/** Is the stream live now? null = could not tell. */
export async function streamLiveNow(): Promise<boolean | null> {
  const cur = await streamCurrent();
  return cur && typeof cur.live === "boolean" ? cur.live : null;
}

/** The facts, read now. A platform that comes up later is not added. */
export function goLiveFacts(): Promise<GoLiveFacts> {
  return readFacts(false);
}

/** The facts for a preview of the go-live post (the Stream tab's Announcement card): the same, except
 *  that while nothing is live the platforms named are the ones set up, as a stream on all of them
 *  would read. */
export function previewFacts(): Promise<GoLiveFacts> {
  return readFacts(true);
}

async function readFacts(preview: boolean): Promise<GoLiveFacts> {
  const cur = await streamCurrent();
  const states = livenessOf(cur)?.platforms ?? {};
  let live = PLATFORM_LABELS.filter(([p]) => states[p]?.state === "live");
  let title: string | null = null;
  let titles: { platform: string; title: string }[] = [];
  try {
    const ytVideoId = typeof cur?.ytVideoId === "string" && cur.ytVideoId ? cur.ytVideoId : null;
    const rows = await Promise.race([platformRows(ytVideoId), new Promise<never>((_, no) => setTimeout(() => no(new Error("slow")), 8000).unref?.())]);
    if (preview && !live.length) live = PLATFORM_LABELS.filter(([p]) => rows.some((r) => r.key === p && r.setUp));
    // The title of the first live platform that shows one; else any platform's.
    const byKey = new Map(rows.map((r) => [r.key as string, r.title]));
    title = live.map(([p]) => byKey.get(p)).find((t) => !!t) ?? rows.map((r) => r.title).find((t) => !!t) ?? null;
    // The same order with every platform that shows one: the live ones, then the rest.
    const order = [...live.map(([p]) => p as string), ...rows.map((r) => r.key as string).filter((k) => !live.some(([p]) => p === k))];
    titles = order.flatMap((p) => { const t = byKey.get(p); return t ? [{ platform: p, title: t }] : []; });
  } catch { title = null; titles = []; }
  const site = siteName();
  return {
    streamer: instanceString("streamer.displayName") || site,
    title,
    titles,
    platforms: live.map(([, label]) => label),
    link: installValue("site.origin") || "",
    site,
  };
}
