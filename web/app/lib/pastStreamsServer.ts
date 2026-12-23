// Past streams, server side: pastStreams.ts over the pool, the YouTube mirror and this install's
// PeerTube. SERVER ONLY.
import pool from "@/lib/db";
import { cachedVods, getVods, type Vod } from "@/app/lib/vods";
import { instanceBool, instanceResolve, instanceString } from "@/app/lib/instanceConfigServer";
import { playOrder } from "@/app/lib/pastStreamTimeline";
import { CAPTION_LANGUAGES } from "@/app/lib/captionLanguages.generated.mjs";
import { canOpenPastStream, listPastStreams, loadPastStream, searchTranscript, transcriptWindow, type PastStream } from "@/app/lib/pastStreams";

const q = (sql: string, params?: unknown[]) => pool.query(sql, params);

/** This install's PeerTube origin while the module is on, else null (its recordings are not played). */
export function peertubeOrigin(): string | null {
  if (!instanceBool("modules.peertube")) return null;
  try { return new URL(instanceString("platform.peertube.url") ?? "").origin; } catch { return null; }
}

/** Every page render asks for the rows: one read a minute serves them all. */
const LIST_MS = 60_000;
let listed: { rows: Vod[]; at: number } | null = null;

/** The Past streams rows: the site's own streams, then the mirror's older ones. A database that
 *  does not answer leaves the mirror's rows, as before (and is asked again next time). */
export async function pastStreams(): Promise<Vod[]> {
  if (listed && Date.now() - listed.at < LIST_MS) return listed.rows;
  const mirror = await getVods();
  try {
    const rows = await listPastStreams(q, mirror, peertubeOrigin() !== null, instanceString("site.timeZone"));
    listed = { rows, at: Date.now() };
    return rows;
  } catch (e) {
    console.warn(`[past-streams] list: ${e instanceof Error ? e.message : "failed"}`);
    return mirror;
  }
}

/** The install's spoken language (`captions.spokenLanguage`): a stream's transcript in it comes first. */
const spoken = () => CAPTION_LANGUAGES.resolve(instanceResolve("captions.spokenLanguage").value, null).spoken;

export async function pastStream(streamId: string): Promise<PastStream | null> {
  return loadPastStream(q, streamId, await getVods(), peertubeOrigin() !== null, playOrder(instanceResolve("pastStreams.playOrder").value), spoken(), instanceString("site.timeZone"));
}

/** Whether the player can open this past stream, for the status answer: against the VOD mirror as
 *  last fetched (a cache read, never a YouTube call on that hot path). */
export async function canOpenStream(streamId: string): Promise<boolean> {
  return canOpenPastStream(q, streamId, cachedVods() ?? [], peertubeOrigin() !== null);
}

export async function transcriptSearch(streamId: string, words: string) {
  return searchTranscript(q, streamId, await getVods(), peertubeOrigin() !== null, words, spoken());
}

/** The kept transcript's lines in `lang` said during a window of an open past stream's clock. */
export async function transcriptLines(stream: PastStream, win: { from: number; to: number }, lang: string) {
  return transcriptWindow(q, stream.streamId, stream.zero, win, lang);
}
