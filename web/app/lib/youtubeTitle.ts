// A YouTube video's title from oEmbed — public, no API key, no quota (the link previews use the
// same endpoint, api/og). For the community fallback playlist's rows (task 84: "the rows show a bare
// video id"). Server-side only. Bounded: one deadline, a size cap, a clean single line or null.
import { readJsonCapped } from "./boundedBody.ts";

/** How long one lookup may take — and so the most a list read waits for its titles. */
export const TITLE_LOOKUP_MS = 4_000;
const MAX_BYTES = 64 * 1024;
export const MAX_TITLE = 200;

/** What oEmbed said: a title; a definite no (it answered 4xx — private, removed, embedding off —
 *  or answered without one); or unknown (a timeout, a network failure, a 5xx or 429: ask again). */
export type TitleLookup = { kind: "title"; title: string } | { kind: "none" } | { kind: "unknown" };

export async function youtubeTitleLookup(videoId: string, fetcher: typeof fetch = fetch): Promise<TitleLookup> {
  if (!/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) return { kind: "none" };
  const watch = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const res = await fetcher(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`, {
      signal: AbortSignal.timeout(TITLE_LOOKUP_MS), redirect: "error", cache: "no-store",
    });
    if (!res.ok) return res.status >= 400 && res.status < 500 && res.status !== 429 ? { kind: "none" } : { kind: "unknown" };
    const j = (await readJsonCapped(res, MAX_BYTES)) as { title?: unknown } | null;
    const title = cleanTitle(j?.title);
    return title ? { kind: "title", title } : { kind: "none" };
  } catch {
    return { kind: "unknown" };
  }
}

/** One line of text, at most MAX_TITLE characters, or null. */
export function cleanTitle(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, MAX_TITLE).join("") : null;
}
