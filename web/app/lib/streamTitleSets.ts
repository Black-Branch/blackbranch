// Who set the stream's title through the site (v185 site.stream_title_sets): one row per title the
// Stream info card sends to a platform, written BEFORE the send, for the admin who pressed Send. A
// go-live post under an admin's own account carries a platform's title only when the newest row
// with those words for that platform is theirs (announce/announceWords.ts), so a row written for a
// send that then fails can only leave a title OUT of such a post. A row that cannot be written stops
// the send (streamInfoServer.ts). The query is injected (the server passes the pool).

import type { PlatformPlan } from "./streamInfo.ts";
import { TITLE_SETS_KEPT } from "./announce/announceHeld.ts";

export type TitleQuery = (sql: string, params: unknown[]) => Promise<unknown>;

/** The titles a send of `picked` writes: each sent platform whose plan changes its title. */
export function titlesSent(plans: readonly PlatformPlan[], picked: readonly string[]): { platform: string; title: string }[] {
  return plans
    .filter((p) => picked.includes(p.key) && p.request && p.accountId)
    .flatMap((p) => p.changes.filter((c) => c.field === "title" && c.to).slice(0, 1).map((c) => ({ platform: p.key, title: c.to })));
}

/** Record them as `by`'s, then keep the newest TITLE_SETS_KEPT per platform. */
export async function recordTitles(query: TitleQuery, by: string, titles: readonly { platform: string; title: string }[]): Promise<void> {
  for (const t of titles) {
    await query(`INSERT INTO site.stream_title_sets (platform, title, matrix_id) VALUES ($1, $2, $3)`, [t.platform, t.title.slice(0, 1000), by]);
    await query(
      `DELETE FROM site.stream_title_sets WHERE platform = $1 AND id NOT IN
         (SELECT id FROM site.stream_title_sets WHERE platform = $1 ORDER BY set_at DESC, id DESC LIMIT $2)`, [t.platform, TITLE_SETS_KEPT]);
  }
}
