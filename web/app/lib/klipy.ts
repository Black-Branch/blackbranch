// KLIPY, as the picker's Gif tab asks it (one of the services behind gifSearch.ts).
//
// KLIPY's own GIF API (not its Tenor-shaped one), asked straight from the viewer's browser with the
// install's public app key, which KLIPY takes in the address's path. Trending until something is
// typed; ONE call per search, as many results as one call may bring (per_page 50), nothing more on
// scroll. The room's rating is KLIPY's content filter. No person id is sent (customer_id), no
// locale, and nothing that asks for an advertisement; an ad that comes anyway is dropped.
import type { GifRating } from "./chatGifSettings.ts";
import type { FoundGif, GifService } from "./gifSearch.ts";

/** Results per call: the most one call may bring (50). */
const KLIPY_LIMIT = 50;

/** The room's highest rating as KLIPY's content filter: high lets G through, medium G and PG,
 *  low up to PG-13, off up to R (no nudity). */
const FILTER: Record<GifRating, string> = { g: "high", pg: "medium", "pg-13": "low", r: "off" };

/** The address for trending (an empty query) or a search. */
function klipyAddress(key: string, rating: GifRating, query: string): string {
  const q = query.trim();
  const p = new URLSearchParams({ per_page: String(KLIPY_LIMIT), content_filter: FILTER[rating] });
  if (q) p.set("q", q);
  return `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/${q ? "search" : "trending"}?${p.toString()}`;
}

type Media = { url?: unknown; width?: unknown; height?: unknown } | undefined;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const int = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** The results in an answer's `data.data`: the small GIF a pick sends, its WebP shown. */
function klipyResults(body: unknown): FoundGif[] {
  const data = (body as { data?: { data?: unknown } } | null)?.data?.data;
  if (!Array.isArray(data)) return [];
  const out: FoundGif[] = [];
  for (const d of data as Record<string, unknown>[]) {
    if (!d || typeof d !== "object" || d.type === "ad") continue;
    const sizes = (d.file ?? {}) as Record<string, Record<string, Media> | undefined>;
    const gif = sizes.sm?.gif;
    const url = str(gif?.url);
    const id = typeof d.id === "number" || typeof d.id === "string" ? String(d.id) : "";
    if (!id || !url) continue;
    out.push({
      id, title: str(d.title), url,
      thumb: str(sizes.sm?.webp?.url) || url,
      w: int(gif?.width), h: int(gif?.height),
    });
  }
  return out;
}

export const KLIPY: GifService = { name: "KLIPY", address: klipyAddress, results: klipyResults };
