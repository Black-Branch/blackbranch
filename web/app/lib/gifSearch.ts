// The GIF search seam: which service the picker's Gif tab asks, chosen by the install's
// `gifs.provider` (GIPHY unless set). Each service is ONE module that knows it alone: its name (the
// tab's search box and the mark its terms ask for), its address, how many results one call brings,
// and its answer's shape (giphy.ts, klipy.ts). One service is asked at a time; results are never
// mixed. Pure: the tab does the fetch.
import type { GifRating } from "./chatGifSettings.ts";
import { GIPHY } from "./giphy.ts";
import { KLIPY } from "./klipy.ts";

export type GifProvider = "giphy" | "klipy";
export const isGifProvider = (v: unknown): v is GifProvider => v === "giphy" || v === "klipy";

/** One result: what the picker shows (a small moving thumbnail) and what a pick sends (the
 *  address exactly as the service gave it, with its size). */
export type FoundGif = { id: string; title: string; thumb: string; url: string; w?: number; h?: number };

export type GifService = {
  /** The service's name, as the tab shows it. */
  name: string;
  /** The address for trending (an empty query) or a search: one call, as many results as it may bring. */
  address: (key: string, rating: GifRating, query: string) => string;
  /** The results in an answer; an entry without an id or an address is left out. */
  results: (body: unknown) => FoundGif[];
};

export function gifService(p: GifProvider): GifService {
  return p === "klipy" ? KLIPY : GIPHY;
}
