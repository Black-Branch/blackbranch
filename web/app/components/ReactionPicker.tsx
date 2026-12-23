"use client";

import { useState, useRef } from "react";
import { createPortal } from "react-dom";
import { emoteCrossOrigin, lowerResEmoteUrl } from "@/app/lib/emoteRes";
import type { EmoteMap } from "@/app/lib/useEmotes";
import { lsSetJSON } from "@/app/lib/safeLocalStorage";
import { Twemoji } from "@/app/lib/twemoji";
import { visibleViewport } from "@/app/lib/visibleViewport";
import { mxcToDownload } from "@/app/lib/matrixMedia";
import EmotePicker from "./EmotePicker";

// ─── Reaction picker (message tap action) ────────────────────────────────────

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "😮", "😢", "🔥", "👀"];

// The viewer's reaction history: [key, uses] pairs, most recently used first, so a tie in uses
// goes to the more recent by position alone. Read from storage on every call (a string read) and
// parsed only when it changed — rows call this in their render body.
const USES_KEY = "bb_reaction_uses";
/** The previous store: the last keys used, newest first. Read once as a seed (one use each). */
const LEGACY_RECENT_KEY = "bb_recent_reactions";
const USES_CAP = 32;
/** The three quick reactions: the most used, filled from the curated list until there are three. */
const QUICK_COUNT = 3;

type Uses = [string, number][];
let usesCache: { raw: string | null; legacyRaw: string | null; uses: Uses } | null = null;

function parseUses(raw: string | null, legacyRaw: string | null): Uses {
  let v: unknown;
  try { v = JSON.parse(raw ?? legacyRaw ?? "[]"); } catch { return []; }
  if (!Array.isArray(v)) return [];
  if (raw === null) return v.filter((k): k is string => typeof k === "string" && k !== "").map((k) => [k, 1]);
  return v.filter((e): e is [string, number] =>
    Array.isArray(e) && typeof e[0] === "string" && e[0] !== "" && typeof e[1] === "number" && e[1] > 0);
}

function readUses(): Uses {
  let raw: string | null = null, legacyRaw: string | null = null;
  try {
    raw = localStorage.getItem(USES_KEY);
    if (raw === null) legacyRaw = localStorage.getItem(LEGACY_RECENT_KEY);
  } catch { /* no storage (server render, blocked): no history */ }
  if (usesCache && usesCache.raw === raw && usesCache.legacyRaw === legacyRaw) return usesCache.uses;
  usesCache = { raw, legacyRaw, uses: parseUses(raw, legacyRaw) };
  return usesCache.uses;
}

/** Keys the viewer has used, most used first, ties to the more recent. */
function rankedHistory(): string[] {
  // Array.prototype.sort is stable, so equal counts keep their recency order.
  return [...readUses()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}

export function getRecentReactions(): string[] {
  const out = rankedHistory().slice(0, QUICK_COUNT);
  for (const k of QUICK_REACTIONS) {
    if (out.length >= QUICK_COUNT) break;
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

export function saveRecentReaction(key: string) {
  const cur = readUses();
  const n = cur.find(([k]) => k === key)?.[1] ?? 0;
  const next: Uses = [[key, n + 1], ...cur.filter(([k]) => k !== key)];
  while (next.length > USES_CAP) {
    // Drop the least used, the oldest of those (searching from the end).
    let drop = next.length - 1;
    for (let i = next.length - 1; i > 0; i--) if (next[i]![1] < next[drop]![1]) drop = i;
    next.splice(drop, 1);
  }
  lsSetJSON(USES_KEY, next);
}

// Render a reaction key: a custom emote image when the key is a known emote
// shortcode, a Discord custom emoji when the aggregate carries its mxc (a
// bridged ":NAME:" reaction), otherwise a unicode emoji via Twemoji. The bridged emoji is the DOWNLOAD, not a thumbnail: a thumbnail of a GIF is one frozen frame, and the <img> is sized by CSS anyway.
export function ReactionKey({ k, emotes, size, mxc }: { k: string; emotes?: EmoteMap; size?: string; mxc?: string | null }) {
  const e = emotes?.[k];
  if (e) {
    return (
      <img
        src={lowerResEmoteUrl(e.url)}
        crossOrigin={emoteCrossOrigin(e.url)}
        alt={k}
        title={k}
        draggable={false}
        className="inline-block object-contain align-middle"
        style={{ height: size ?? "1.1em", width: "auto" }}
      />
    );
  }
  const src = mxc ? mxcToDownload(mxc) : null;
  if (src) return <MxcReactionKey src={src} k={k} size={size} />;
  return <Twemoji emoji={k} size={size ?? "1.1em"} />;
}

/** A custom emoji's picture; when it cannot load (signed out, the site may not serve it — forumReader.ts
 *  THE RULE), its `:shortcode:` as text instead of a broken picture. */
function MxcReactionKey({ src, k, size }: { src: string; k: string; size?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <span data-reaction-text="" className="align-middle">{k.startsWith("mxc://") ? ":emoji:" : k}</span>;
  }
  return (
    <img
      src={src}
      alt={k}
      title={k}
      draggable={false}
      onError={() => setFailed(true)}
      className="inline-block object-contain align-middle"
      style={{ height: size ?? "1.1em", width: "auto" }}
    />
  );
}

/** The picker's height, px (EmotePicker's popover): the point is lifted so the whole picker fits above it. */
const PICKER_H = 320;
const PICKER_W = 280;

// The message-react picker: the site's one picker (EmotePicker) with the Emote and Emoji tabs and
// no Gif (a GIF is not a reaction). Its emotes are the site catalog only — the person's own Twitch
// emotes do not carry into a reaction. Reacting with an emote sends its shortcode as the m.reaction
// key (our own feature; other clients show the text). It hangs off the point it was opened from.
export function ReactionPicker({
  x, y, emotes, onPick, onClose,
}: {
  x: number; y: number;
  emotes: EmoteMap;
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  // Visible viewport, not `window.inner*` — this opens from MsgContextMenu's
  // "React" row, which leaves the soft keyboard up (same fix as ContextMenu).
  const vp = visibleViewport();
  const top = Math.min(Math.max(y, vp.top + PICKER_H + 16), vp.top + vp.height - 8);
  // The popover's right edge sits on the anchor: half the picker right of the point centres it.
  const left = x + PICKER_W / 2;

  if (typeof document === "undefined") return null;
  return (
    <>
      {createPortal(<span ref={anchorRef} aria-hidden style={{ position: "fixed", left, top, width: 0, height: 0 }} />, document.body)}
      <EmotePicker
        anchorRef={anchorRef}
        emotes={emotes}
        emoji
        focusSearch={false}
        onSelect={(key) => { onPick(key); saveRecentReaction(key); onClose(); }}
        onClose={onClose}
      />
    </>
  );
}
