"use client";

// The picker's Gif tab (EmotePicker, both composers): the GIF service's trending GIFs until something
// is typed, then a search (debounced), asked straight from this browser with the install's public key
// and the room's rating. Nothing is fetched before the tab opens, and ONE call answers each query:
// the service's allowance is shared by the whole site, so nothing more is asked on scroll, and an
// answer is kept (`held`) while the picker is open. Each GIF is shown at its
// own shape, never cropped, two to a row at the height they share. A pick posts at once as its own
// message (the source's `onPick`); the draft in the box is left alone.
//
// Everything about the service itself (its address, answer, name) is behind lib/gifSearch.ts, which
// picks the install's one service. Thumbnails load with no referrer, and only when scrolled near. The
// service's name is the search box's placeholder and its mark sits under the results, as its terms ask.

import { useEffect, useRef, useState } from "react";
import { gifService, type FoundGif, type GifProvider } from "@/app/lib/gifSearch";
import type { GifRating } from "@/app/lib/chatGifSettings";
import { useLookahead } from "@/app/lib/useLookahead";

/** How long typing must pause before a search is asked, ms. */
const DEBOUNCE_MS = 400;
/** The tallest a row may be, px: two rows still fit in the picker. */
const ROW_MAX_H = 112;

/** What a composer hands the picker to offer the Gif tab. */
export type GifSource = {
  /** The install's GIF service and its public key. */
  provider: GifProvider;
  key: string;
  rating: GifRating;
  /** Sends the pick; answers a label to show when it did not go, else null. */
  onPick: (g: FoundGif) => Promise<string | null>;
};

type Failed = "refused" | "down";
/** The last answer that came: its query, and why it failed (null: its GIFs are held). */
type Answer = { q: string; failed: Failed | null };

export default function GifTab({ source, onClose }: {
  source: GifSource;
  onClose: () => void;
}) {
  const { key, rating } = source;
  const service = gifService(source.provider);
  const name = service.name;
  // Each query's answer while the picker is open; null while its one call is on its way. The
  // picker keeps this tab mounted (hidden) once opened, so this, the search and a call on its way
  // all outlive a visit to another tab.
  const [held] = useState(() => new Map<string, FoundGif[] | null>());
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const lookahead = useLookahead(scrollerRef);

  useEffect(() => { searchRef.current?.focus(); }, []);

  // Trending at once; a typed search after the pause.
  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(() => setAsked(q), q ? DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [query]);

  // A held answer is read straight from `held` below; only a query neither held nor already on its
  // way is asked (a remount while one is on its way asks nothing again). A failed query is let go,
  // so asking it again later is a new call.
  useEffect(() => {
    if (held.has(asked)) return;
    held.set(asked, null);
    fetch(service.address(key, rating, asked), { referrerPolicy: "no-referrer", credentials: "omit" })
      .then(async (r): Promise<Failed | null> => {
        if (!r.ok) return "refused";
        held.set(asked, service.results(await r.json()));
        return null;
      })
      .catch((): Failed => "down")
      .then((f) => {
        if (f) held.delete(asked);
        setAnswer({ q: asked, failed: f });
      });
  }, [asked, key, rating, held, service]);

  async function pick(g: FoundGif) {
    if (busy) return;
    setBusy(true);
    setLabel(null);
    const said = await source.onPick(g).catch(() => "Not sent");
    setBusy(false);
    if (said) setLabel(said);
    else onClose();
  }

  const kept = held.get(asked) ?? undefined;
  const failed = !kept && answer?.q === asked ? answer.failed : null;
  const shown = kept ?? [];
  const rows: FoundGif[][] = [];
  for (let i = 0; i < shown.length; i += 2) rows.push(shown.slice(i, i + 2));

  return (
    <>
      <div className="px-2 pt-2 pb-1 shrink-0">
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${name}`}
          aria-label={`Search ${name}`}
          className="w-full bg-surface-2 border border-edge text-strong placeholder-muted text-xs rounded px-2 py-1 outline-none focus:ring-1 focus:ring-edge-strong"
        />
      </div>
      <div ref={scrollerRef} className="overflow-y-auto thin-scrollbar p-1 flex-1" data-gif-picker="">
        {failed ? (
          <p role="status" className="text-muted text-xs text-center py-4" data-gif-state={failed}>
            {failed === "refused" ? `${name} refused the search` : `${name} did not answer`}
          </p>
        ) : kept && !shown.length ? (
          <p role="status" className="text-muted text-xs text-center py-4" data-gif-state="empty">No GIFs found</p>
        ) : (
          <div className="flex flex-col gap-1">
            {rows.map((row) => (
              // Two GIFs share a row's width in proportion to their shapes, so both stand at one
              // height (flex-grow by aspect ratio), capped so a row never outgrows the picker.
              <div key={row[0]!.id} className="flex items-start justify-center gap-1">
                {row.map((g) => {
                  const ar = g.w && g.h ? g.w / g.h : 1;
                  return (
                    <button
                      key={g.id}
                      ref={lookahead}
                      type="button"
                      title={g.title || "GIF"}
                      disabled={busy}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void pick(g)}
                      className="rounded overflow-hidden bg-surface-2 hover:ring-1 hover:ring-edge-strong disabled:opacity-50"
                      style={{ flexGrow: ar, flexShrink: 1, flexBasis: 0, aspectRatio: `${ar}`, maxWidth: `${Math.round(ROW_MAX_H * ar)}px` }}
                      data-gif-result={g.id}
                    >
                      <img data-src={g.thumb} alt={g.title || "GIF"} referrerPolicy="no-referrer" decoding="async"
                        className="block w-full h-full object-contain" style={{ color: "transparent" }} />
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-edge px-2 py-1 shrink-0 text-3xs">
        <span role={label ? "alert" : undefined} className="text-red-300 truncate" data-gif-label="">{label}</span>
        <span className="shrink-0 font-bold tracking-wide text-secondary" data-giphy-mark="">Powered by {name}</span>
      </div>
    </>
  );
}
