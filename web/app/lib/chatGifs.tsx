"use client";
// GIFs in the live chat's rows (v199). A line keeps its text, each GIF's bracketed placeholder in it;
// `ChatMsg.gifs` maps a placeholder to what is drawn in its place. Drawn ONLY in the live chat's
// message rows (ChatMessage's `showGifs`, set by the chat lists): reply previews, pins,
// notifications and the overlays keep the text. A GIF sent from the Community composer is its own
// event shape (matrixGif.ts), drawn by MatrixGifBox in the same box.
//
// Two switches, both of which leave the text: the room's (`gifMode` off, from site.chat_settings,
// read with slow mode at /api/mod/slowmode and moved live by the `chat_settings` frame) and the
// person's own (Show GIFs, settingsRegistry `gifsOn`).
//
// Every address is held to the GIF address rule (config/gif-address.mjs) again here; one that fails
// is drawn as its text. The image sits in a box of a fixed height, so a GIF that loads late never
// moves the list.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { GIF_ADDRESS } from "./gifAddress.generated.mjs";
import { useSetting } from "./useSetting.ts";
import type { ChatGif } from "./chatMsg.ts";
import { isGifMode, isGifRating, type GifMode, type GifRating } from "./chatGifSettings.ts";
import { isGifProvider, type GifProvider } from "./gifSearch.ts";

/** The box's height, px, at GIF size 100% (settingsRegistry `gifScale`, the `--chat-gif-scale` var). */
const GIF_BOX_HEIGHT = 112;

/** The room's GIFs as the page knows them: the mode (null until a read answers or a frame says it),
 *  for the composers' GIF search the rating, the install's GIF service and that service's key
 *  (null = unset), and the seconds one person waits between GIFs. */
export type GifRoom = { mode: GifMode | null; rating: GifRating; provider: GifProvider; key: string | null; gap: number };

// One per page. The server render and every row before the mode is known draw the text, so a room
// set to off never fetches a GIF.
const UNKNOWN: GifRoom = { mode: null, rating: "pg", provider: "giphy", key: null, gap: 30 };
let room: GifRoom = UNKNOWN;
let asked = false;
const listeners = new Set<() => void>();
function setRoom(next: Partial<GifRoom>): void {
  const r = { ...room, ...next };
  if (r.mode === room.mode && r.rating === room.rating && r.provider === room.provider && r.key === room.key && r.gap === room.gap) return;
  room = r;
  for (const l of listeners) l();
}
const isGap = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
/** A `chat_settings` frame (useChatMessages): each GIF setting it carries moves the page's copy. */
function onSettings(e: Event): void {
  const d = (e as CustomEvent<{ gifMode?: unknown; gifRating?: unknown; gifGapSeconds?: unknown }>).detail ?? {};
  setRoom({
    ...(isGifMode(d.gifMode) ? { mode: d.gifMode } : {}),
    ...(isGifRating(d.gifRating) ? { rating: d.gifRating } : {}),
    ...(isGap(d.gifGapSeconds) ? { gap: d.gifGapSeconds } : {}),
  });
}
function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) window.addEventListener("bb:chat-settings", onSettings);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener("bb:chat-settings", onSettings);
  };
}
const read = () => room;
const unknown = () => UNKNOWN;

/** The room's GIFs: read once per page, the mode then moved by the live `chat_settings` frame. A read
 *  that fails or answers no mode lets the next mount ask again. */
export function useGifRoom(): GifRoom {
  useEffect(() => {
    if (asked) return;
    asked = true;
    fetch("/api/mod/slowmode", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { gifMode?: unknown; gifRating?: unknown; gifGapSeconds?: unknown; gifProvider?: unknown; giphyKey?: unknown; klipyKey?: unknown } | null) => {
        if (!isGifMode(d?.gifMode)) { asked = false; return; }
        // The install's one service and ITS key: with KLIPY chosen, a GIPHY key is not a Gif tab.
        const provider = isGifProvider(d.gifProvider) ? d.gifProvider : "giphy";
        const key = provider === "klipy" ? d.klipyKey : d.giphyKey;
        setRoom({
          mode: d.gifMode,
          rating: isGifRating(d.gifRating) ? d.gifRating : "pg",
          provider,
          key: typeof key === "string" && key ? key : null,
          gap: isGap(d.gifGapSeconds) ? d.gifGapSeconds : UNKNOWN.gap,
        });
      })
      .catch(() => { asked = false; });
  }, []);
  return useSyncExternalStore(subscribe, read, unknown);
}

/** Whether a live chat list draws GIFs: the room's mode is known and not off, and the person's Show
 *  GIFs is on. Read once per list and passed to each row (ChatMessage's `showGifs`). */
export function useShowGifs(): boolean {
  const { mode } = useGifRoom();
  const mine = useSetting("chatStyle_gifs") !== "0";
  return mode !== null && mode !== "off" && mine;
}

/** Whether this person may send a GIF, the one answer both composers offer the picker's Gif tab by (the
 *  live chat's send route decides the same way): the install's GIF service's key set, signed in, and the room's mode
 *  `everyone`, or `subscribers` with a Supporter or staff. */
export function mayGif(r: GifRoom, who: { signedIn: boolean; supporter: boolean | undefined; isAdmin: boolean; isMod: boolean }): boolean {
  return !!r.key && who.signedIn
    && (r.mode === "everyone" || (r.mode === "subscribers" && (who.supporter === true || who.isAdmin || who.isMod)));
}

/** One GIF in its fixed-height box (times the person's GIF size). Its width follows the GIF's own
 *  proportions when known, never wider than the row. */
function ChatGifBox({ gif, alt }: { gif: ChatGif; alt: string }) {
  const sized = !!(gif.w && gif.h);
  return (
    <span
      data-chat-gif=""
      style={{
        display: "inline-block", height: `calc(${GIF_BOX_HEIGHT}px * var(--chat-gif-scale, 1))`,
        aspectRatio: sized ? `${gif.w} / ${gif.h}` : undefined,
        maxWidth: "100%", verticalAlign: "bottom", overflow: "hidden",
      }}
    >
      <img
        src={gif.url}
        alt={alt}
        title={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        style={{ display: "block", height: "100%", width: sized ? "100%" : "auto", maxWidth: "100%", objectFit: "contain" }}
      />
    </span>
  );
}

/** A GIF sent from the Community composer (matrixGif.ts), in a Community row or DM: its box, or with
 *  the person's Show GIFs off, `text` (the event's body, its address). */
export function MatrixGifBox({ gif, text }: { gif: ChatGif & { title: string }; text: ReactNode }) {
  const on = useSetting("chatStyle_gifs") !== "0";
  return on ? <ChatGifBox gif={gif} alt={gif.title} /> : <>{text}</>;
}

/**
 * A line's text with each GIF placeholder drawn as its GIF. `piece` renders the text between them
 * (renderText). A placeholder whose entry fails the rule stays text.
 */
export function renderWithGifs(text: string, gifs: Record<string, ChatGif>, piece: (t: string) => ReactNode): ReactNode[] {
  const good = new Map<string, ChatGif>();
  for (const [key, g] of Object.entries(gifs)) {
    if (good.size >= GIF_ADDRESS.MAX_GIFS) break;
    if (GIF_ADDRESS.placeholder(key) && g && GIF_ADDRESS.gifUrl(g.url)) good.set(key, g);
  }
  if (!good.size) return [piece(text)];
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  for (;;) {
    let at = -1;
    let hit = "";
    for (const key of good.keys()) {
      const i = rest.indexOf(key);
      if (i >= 0 && (at < 0 || i < at)) { at = i; hit = key; }
    }
    if (at < 0) break;
    if (at > 0) out.push(<span key={`t${n++}`}>{piece(rest.slice(0, at))}</span>);
    out.push(<ChatGifBox key={`g${n++}`} gif={good.get(hit)!} alt={hit} />);
    rest = rest.slice(at + hit.length);
  }
  if (rest) out.push(<span key={`t${n++}`}>{piece(rest)}</span>);
  return out;
}
