// The fallback playlist's titles, filled in on a list read (task 84 gave rows their YouTube title;
// task 87 made "each video is asked once" true).
//
// A video oEmbed says no to (private, removed, embedding off) is remembered as TITLE_MISS, an empty
// title stored in its row — no migration, and it survives a restart because it is in the table, not
// in a process. Everything that shows a title reads the miss as no title, so the list and the player
// show the bare id. A timeout or a 5xx is not a no: nothing is stored and a later read asks again.
// A list read waits at most `deadlineMs` (one lookup's time) however many are asked; an answer that
// comes later is still saved, for the next read.
import type { PoolClient } from "pg";
import type { TitleLookup } from "./youtubeTitle.ts";

/** The stored marker for "YouTube answered, and gave no title". */
export const TITLE_MISS = "";

/** A stored title as a reader shows it: the miss marker is no title. */
export function shownTitle(t: string | null): string | null {
  return t ? t : null;
}

type Row = { id: number; video_id: string; title: string | null };

export async function backfillTitles(rows: Row[], deps: {
  lookup: (videoId: string) => Promise<TitleLookup>;
  save: (id: number, title: string) => Promise<void>;
  deadlineMs: number;
  perRead: number;
}): Promise<void> {
  // Never asked = NULL. The miss marker is an answer, so a row holding it is not asked again.
  const missing = rows.filter((r) => r.title === null).slice(0, deps.perRead);
  if (!missing.length) return;
  const all = Promise.all(missing.map(async (r) => {
    const got = await deps.lookup(r.video_id).catch((): TitleLookup => ({ kind: "unknown" }));
    if (got.kind === "unknown") return;
    const title = got.kind === "title" ? got.title : TITLE_MISS;
    r.title = title;
    await deps.save(r.id, title).catch(() => {});
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((done) => { timer = setTimeout(done, deps.deadlineMs); })]);
  clearTimeout(timer);
}

/** The save the route uses: only a row still never asked is written (two reads at once write once). */
export function titleSaver(db: Pick<PoolClient, "query">) {
  return async (id: number, title: string) => {
    await db.query(`UPDATE site.community_loop_videos SET title = $2 WHERE id = $1 AND title IS NULL`, [id, title]);
  };
}
