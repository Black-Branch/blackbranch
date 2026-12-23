// A GIF sent from the site's own composer (the GIPHY picker): ONE line whose text is the GIF's
// bracketed title and whose `gifs` map holds that one GIF under the same text, the shape job A's rows
// draw (chatGifs.tsx) and stream-api stores. Platforms get the text alone.
//
// Built in the browser (gifLine) and checked again by /api/chat/send (checkGifLine), both against the
// shared GIF address rule (config/gif-address.mjs), so a picked GIF that the rule refuses is never sent
// and a hand-made request is held to the same shape.
import { GIF_ADDRESS } from "./gifAddress.generated.mjs";
import { sanitizeChatMessage } from "./sanitize.ts";
import type { ChatGif } from "./chatMsg.ts";

/** The longest title kept, in characters (the brackets come on top). */
const GIF_TITLE_MAX = 120;
/** The largest width or height a sent GIF may name, px. */
const DIM_MAX = 1000;

export type GifLine = { text: string; gifs: Record<string, ChatGif> };

/** What a picked GIF reads as: its title cleaned the way the send route cleans a line (no `|`, which
 *  would mark a hidden part), cut to GIF_TITLE_MAX, in brackets; `[GIF]` when nothing is left. */
function gifPlaceholder(title: string): string {
  const clean = [...sanitizeChatMessage(title.replace(/\|/g, " "), 1000).replace(/\s+/g, " ").trim()]
    .slice(0, GIF_TITLE_MAX).join("").trim();
  return `[${clean || "GIF"}]`;
}

const dim = (v: unknown): number | null | undefined =>
  v === undefined || v === null ? undefined : Number.isInteger(v) && (v as number) >= 1 && (v as number) <= DIM_MAX ? (v as number) : null;

/** The line for a picked GIF, or null when its id or address fails the rule (nothing is sent). */
export function gifLine(g: { id: string; title: string; url: string; w?: number; h?: number }): GifLine | null {
  const id = GIF_ADDRESS.gifId(g.id);
  const url = GIF_ADDRESS.gifUrl(g.url);
  if (!id || !url) return null;
  const text = gifPlaceholder(g.title);
  const w = dim(g.w);
  const h = dim(g.h);
  return { text, gifs: { [text]: { id, url, ...(w && h ? { w, h } : {}) } } };
}

/**
 * The send route's check of a GIF line: exactly one entry, keyed by the line's whole text, with an
 * id, an address the rule accepts unchanged, and a width and height that are whole numbers from 1 to
 * 1000 when given. Answers the map to forward, or null.
 */
export function checkGifLine(raw: unknown, message: string): Record<string, ChatGif> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length !== 1) return null;
  const [key, v] = entries[0]!;
  if (key !== message || !GIF_ADDRESS.placeholder(key) || !v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  const id = GIF_ADDRESS.gifId(e.id);
  const url = GIF_ADDRESS.gifUrl(e.url);
  const w = dim(e.w);
  const h = dim(e.h);
  if (!id || !url || w === null || h === null) return null;
  return { [key]: { id, url, ...(w && h ? { w, h } : {}) } };
}
