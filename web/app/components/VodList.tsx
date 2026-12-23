"use client";

import PlatformIcon, { hasPlatformIcon } from "@/app/components/PlatformIcon";
import { platformColorVar } from "@/app/lib/platformColors";
import { platformLabel } from "@/app/lib/platforms";
import { vodPlatforms, vodStill } from "@/app/lib/vodRow";
import { type Vod } from "@/app/lib/vods";

// The list of past broadcasts, rendered bare: its hosts (the dock's tab and the chat side panel's)
// already name the pane and provide the surface, so chrome here would make it read as a separate panel.
//
// Each row: the stream's still (vodRow.ts; a row without one keeps an empty block of the same size, so
// the titles line up), its title, and its length, recency and the marks of the platforms holding a
// recording. The text is the pages' (text-sm / text-xs under .page-text-scope: Text › Pages), as Home's
// lists are; the message text size does not reach it. Clicking a row hands the VOD up to StreamView,
// which swaps the player to it.
export default function VodList({
  vods,
  activeId,
  onPick,
}: {
  vods: Vod[];
  activeId: string | null;
  onPick: (v: Vod) => void;
}) {
  return (
    <div className="absolute inset-0 overflow-y-auto no-scrollbar page-text-scope">
      <ul className="divide-y divide-edge">
        {vods.map((v) => {
          const active = v.id === activeId;
          const still = vodStill(v);
          const platforms = vodPlatforms(v);
          return (
            <li key={v.id}>
              <button
                onClick={() => onPick(v)}
                className={`group flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                  active ? "bg-surface-2" : "hover:bg-surface-1"
                }`}
              >
                {still ? (
                  <img
                    data-vod-still=""
                    src={still}
                    alt=""
                    aria-hidden
                    loading="lazy"
                    className="w-16 h-9 rounded object-cover shrink-0 bg-surface-3"
                    onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
                  />
                ) : (
                  <span data-vod-still="none" aria-hidden className="w-16 h-9 rounded shrink-0 bg-surface-3" />
                )}
                <div className="min-w-0 flex-1">
                  <p className={`truncate text-sm leading-5 font-medium ${active ? "text-strong" : "text-strong/90 group-hover:text-strong"}`}>
                    {v.title || "Untitled broadcast"}
                  </p>
                  <div className="flex items-center gap-2 text-xs leading-4 text-strong/40">
                    {v.duration && <span className="tabular-nums">{v.duration}</span>}
                    {v.duration && v.when && <span aria-hidden>·</span>}
                    {v.when && <span className="truncate">{v.when}</span>}
                    {platforms.length > 0 && (
                      <span data-vod-platforms="" className="inline-flex shrink-0 items-center gap-1.5">
                        <span className="sr-only">{platforms.map(platformLabel).join(", ")}</span>
                        {platforms.map((p) => hasPlatformIcon(p) ? (
                          <span key={p} data-vod-platform={p} title={platformLabel(p)} className="inline-flex" style={{ color: platformColorVar(p) }}>
                            <PlatformIcon platform={p} size="1.1em" />
                          </span>
                        ) : (
                          <span key={p} data-vod-platform={p} aria-hidden>{platformLabel(p)}</span>
                        ))}
                      </span>
                    )}
                  </div>
                </div>
                {active && (
                  <span className="shrink-0 text-xs font-medium text-accent">
                    Now playing
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
