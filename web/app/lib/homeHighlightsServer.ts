// Home's Highlights, read for the page (homeCache.ts getHomePayload lays them over the 60 s body)
// and dropped by every web path that takes a pin or its line down, so the next Home read no longer
// carries it (homeHighlights.ts says the bound for the rest). SERVER ONLY.
import pool from "@/lib/db";
import { createHighlightsCache, loadHighlights, HIGHLIGHTS_TTL_MS, type HomeHighlight } from "@/app/lib/homeHighlights";
import { HOME_LIST_MAX } from "@/app/lib/homePayload";

const cache = createHighlightsCache<HomeHighlight[]>(() => loadHighlights((sql, params) => pool.query(sql, params), HOME_LIST_MAX.highlights), HIGHLIGHTS_TTL_MS);

/** The highlights as they are now (at most HIGHLIGHTS_TTL_MS old, never older than a take-down). */
export function getHomeHighlights(): Promise<HomeHighlight[]> {
  return cache.get();
}

/** A pin or its line was taken down (or a pin replaced): the next Home read asks again. */
export function dropHomeHighlights(): void {
  cache.drop();
}
