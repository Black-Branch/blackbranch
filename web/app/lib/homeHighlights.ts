// Home's Highlights: the chat messages pinned most recently (by a moderator or by the crowd's
// upvotes), newest first — what everyone in chat already saw pinned above it. SERVER ONLY (the
// query is handed in). What it never shows:
//   · a message with a pin a moderator TOOK DOWN (unpinning is the fast way to get something off
//     the screen). How a pin ended is recorded by the path that ended it (v186
//     site.pinned_messages.ended_by: replaced | expired | takedown; pinEnders.test.ts holds every
//     ender to it). A pin that ended before the column existed has no record: it is left out too —
//     closed, never guessed from its timing;
//   · a pinned message deleted since (by a mod, or with its account; an erased person's lines are
//     deleted and their pins' copies blanked), by the visibility rule chat itself reads
//     (messageVisibleSql), and an erased person's kept lines (ERASED_CANONICAL);
//   · a pinned EVENT card (a tip, a gift, a sub — Home carries no money, ADR 0031).
// When: a take-down made through web (the pin routes, a mod delete or purge, an account deletion)
// is off the next Home read at once; one that never passes through web (a platform-side delete via
// stream-api) within HIGHLIGHTS_TTL_MS; a Home page already open, at its next poll (60 s).
// A message pinned twice shows once. What reaches a viewer is the pin's own snapshot (the name and
// text chat showed under the pin) — never an account or canonical id.
import { messageVisibleSql } from "./instanceSchema.generated.mjs";
import { NATIVE_SQL } from "./nativePlatform.ts";
import { ERASED_CANONICAL } from "./erasedPerson.ts";

export type HomeHighlight = {
  id: number;
  platform: string;
  name: string;
  text: string;
  emotes: Record<string, string> | null;
  /** ms epoch the message was pinned. */
  ts: number;
};

type Query = (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
type Row = { id: string; platform: string; username: string; message: string; emotes: Record<string, string> | null; created_at: string | Date };

/** How long one read of the highlights is reused. Highlights stay OUT of the 60 s Home body: a
 *  take-down that never passes through web (a platform-side delete via stream-api) leaves Home
 *  within this; one that does (the pin routes, a mod delete) drops it at once (dropHomeHighlights).
 *  A Home page already open drops it at its next poll, like every other card. */
export const HIGHLIGHTS_TTL_MS = 5_000;

/** One shared read of `load`, reused for `ttlMs`. `drop()` forgets it, and a read already running
 *  when `drop()` is called is never remembered nor handed to a later caller: it may have read the
 *  line just taken down. Pure (load and clock handed in). */
export function createHighlightsCache<T>(load: () => Promise<T>, ttlMs: number = HIGHLIGHTS_TTL_MS, now: () => number = Date.now) {
  let gen = 0;
  let cached: { at: number; gen: number; data: T } | null = null;
  let inflight: { gen: number; p: Promise<T> } | null = null;
  return {
    get(): Promise<T> {
      if (cached && cached.gen === gen && now() - cached.at < ttlMs) return Promise.resolve(cached.data);
      if (inflight && inflight.gen === gen) return inflight.p;
      const g = gen;
      const p = load()
        .then((data) => { if (g === gen) cached = { at: now(), gen: g, data }; return data; })
        .finally(() => { if (inflight?.p === p) inflight = null; });
      inflight = { gen: g, p };
      return p;
    },
    drop(): void {
      gen += 1;
      cached = null;
    },
  };
}

/** The newest `limit` highlights. */
export async function loadHighlights(query: Query, limit: number): Promise<HomeHighlight[]> {
  const { rows } = await query(
    `SELECT * FROM (
       SELECT DISTINCT ON (p.platform, p.message_id) p.id, p.platform, p.username, p.message, p.emotes, p.created_at
         FROM site.pinned_messages p
        WHERE ((p.platform IN ${NATIVE_SQL} AND EXISTS (
                 SELECT 1 FROM site.chat_messages m
                  WHERE m.id = p.message_id AND m.event_kind IS NULL AND ${messageVisibleSql("m")}))
            OR (p.platform NOT IN ${NATIVE_SQL} AND EXISTS (
                 SELECT 1 FROM stream.chat_log cl
                  WHERE cl.id = p.message_id AND cl.platform = p.platform AND ${messageVisibleSql("cl")}
                    AND cl.user_id <> '${ERASED_CANONICAL}')))
          AND NOT EXISTS (
                SELECT 1 FROM site.pinned_messages x
                 WHERE x.platform = p.platform AND x.message_id = p.message_id
                   AND NOT x.active AND (x.ended_by IS NULL OR x.ended_by NOT IN ('replaced', 'expired')))
        ORDER BY p.platform, p.message_id, p.created_at DESC
     ) h
     ORDER BY h.created_at DESC
     LIMIT $1`,
    [limit],
  );
  return (rows as Row[])
    .filter((r) => r.message.trim() !== "")
    .map((r) => ({
      id: Number(r.id),
      platform: r.platform,
      name: r.username,
      text: r.message,
      emotes: r.emotes ?? null,
      ts: new Date(r.created_at).getTime(),
    }));
}
