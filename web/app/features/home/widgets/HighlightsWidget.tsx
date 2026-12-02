"use client";
import type { HomeHighlight } from "@/app/lib/homeHighlights";
import { agoLabel } from "@/app/lib/relativeTime";
import { renderText } from "@/app/lib/renderText";
import { useSetting } from "@/app/lib/useSetting";
import { HomeLines } from "./HomeLines";

// Highlights: the chat messages pinned most recently — what chat saw pinned above it — newest
// first, `count` of them (two lines of text each, so a line has one height: cardRows.ts), each with who said it and when it was pinned (`details`). The text
// wears its own stored emotes (platform emotes; a site emote stored as a word stays a word, as on
// the Leaderboard's Top messages) and Behavior › Hide swear words, like the pinned banner.
const EMPTY_EMOTES = {};

export function HighlightsWidget({ highlights, loading, nowMs, count = 4, details = true }: {
  highlights: HomeHighlight[] | null;
  loading: boolean;
  nowMs: number;
  count?: number;
  details?: boolean;
}) {
  const mask = useSetting("chatStyle_profanityFilter") === "1";
  if (highlights === null) return <p>{loading ? "Loading…" : "Couldn't load right now."}</p>;
  if (highlights.length === 0) return <p className="text-muted">Nothing yet</p>;
  return (
    <HomeLines className="flex flex-col gap-2">
      {highlights.slice(0, count).map((h) => (
        <li key={h.id} className={`min-w-0 ${details ? "min-h-14" : "min-h-10"}`}>
          <p className="whitespace-pre-wrap break-words line-clamp-2">{renderText(h.text, EMPTY_EMOTES, h.emotes, undefined, { mask })}</p>
          {details && (
            <p className="text-xs text-muted truncate">
              <span className="text-secondary">{h.name}</span> · pinned {agoLabel(new Date(h.ts).toISOString(), nowMs)}
            </p>
          )}
        </li>
      ))}
    </HomeLines>
  );
}
