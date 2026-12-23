// GIPHY, as the picker's Gif tab asks it (one of the services behind gifSearch.ts).
//
// Asked straight from the viewer's browser with the install's public key, trending until something
// is typed. The key's allowance is small and shared by the whole site, so the tab makes ONE call per
// search and asks for as many results as one call may bring; nothing more is asked on scroll. No
// analytics calls (no pingbacks, no random id).
import type { GifRating } from "./chatGifSettings.ts";
import type { FoundGif, GifService } from "./gifSearch.ts";

/** Results per call: the most one call may bring with a GIPHY key (50). */
const GIPHY_LIMIT = 50;

/** The address for trending (an empty query) or a search. */
function giphyAddress(key: string, rating: GifRating, query: string): string {
  const q = query.trim();
  const p = new URLSearchParams({ api_key: key, limit: String(GIPHY_LIMIT), rating });
  if (q) p.set("q", q);
  return `https://api.giphy.com/v1/gifs/${q ? "search" : "trending"}?${p.toString()}`;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const int = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** The results in an answer's `data`: the fixed-height GIF a pick sends, the small one shown. */
function giphyResults(body: unknown): FoundGif[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: FoundGif[] = [];
  for (const d of data as Record<string, unknown>[]) {
    const images = (d?.images ?? {}) as Record<string, Record<string, unknown> | undefined>;
    const big = images.fixed_height;
    const url = str(big?.url);
    const id = str(d?.id);
    if (!id || !url) continue;
    out.push({
      id, title: str(d.title), url,
      thumb: str(images.fixed_height_small?.url) || url,
      w: int(big?.width), h: int(big?.height),
    });
  }
  return out;
}

export const GIPHY: GifService = { name: "GIPHY", address: giphyAddress, results: giphyResults };
