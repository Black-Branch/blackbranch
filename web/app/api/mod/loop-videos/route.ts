import pool from "@/lib/db";
import { requireMod } from "@/app/lib/admin";
import { parseYoutubeLink } from "@/app/lib/youtubeId";
import { reorderByPriority } from "@/app/lib/reorderPriority";
import { cleanTitle, youtubeTitleLookup, TITLE_LOOKUP_MS } from "@/app/lib/youtubeTitle";
import { backfillTitles, shownTitle, titleSaver, TITLE_MISS } from "@/app/lib/loopVideoTitles";
import { instanceBool } from "@/app/lib/instanceConfigServer";
import { NextRequest } from "next/server";

// Community loop videos (mod only) — the playlist the community player loops
// when NOBODY is live. See migrations/migrate-v77.sql for why this list is
// global rather than per-featured-streamer.
//
//   GET    — the list, priority order
//   POST   — add:    { url, title? }  (a YouTube URL or a bare video id)
//   DELETE — remove: { id }
//   PATCH  — reorder: { order: number[] }

const TABLE = "site.community_loop_videos";

/** Rows never asked about get their title from oEmbed (no key, no quota) on a list read, a few at a
 *  time, all at once: the read waits at most one lookup's time (TITLE_LOOKUP_MS). YouTube's "no" is
 *  stored as an empty title, so each video is asked once; the list shows it as the bare id
 *  (loopVideoTitles.ts). */
const BACKFILL_PER_READ = 5;

type LoopRow = { id: number; video_id: string; title: string | null; priority: number };
/** A row as the panel reads it: the miss marker is no title. */
const shown = (r: LoopRow): LoopRow => ({ ...r, title: shownTitle(r.title) });

export async function GET() {
  const me = await requireMod();
  if (me instanceof Response) return me;
  const { rows } = await pool.query<LoopRow>(
    `SELECT id, video_id, title, priority FROM ${TABLE} ORDER BY priority ASC`
  );
  await backfillTitles(rows, {
    lookup: (v) => youtubeTitleLookup(v), save: titleSaver(pool), deadlineMs: TITLE_LOOKUP_MS, perRead: BACKFILL_PER_READ,
  });
  return Response.json({ videos: rows.map(shown), replayLastVod: instanceBool("community.replayLastVod") });
}

export async function POST(req: NextRequest) {
  const me = await requireMod();
  if (me instanceof Response) return me;

  const body = await req.json().catch(() => ({}));
  const parsed = parseYoutubeLink(String(body.url ?? "").slice(0, 2048));
  if ("error" in parsed) return Response.json({ error: parsed.error }, { status: 400 });
  const videoId = parsed.id;
  // The video's own title (oEmbed), unless the mod gave one; the id stays the fallback.
  // A video YouTube says no to is stored as the miss marker at once, so no list read asks again.
  const typed = cleanTitle(body.title);
  const looked = typed ? null : await youtubeTitleLookup(videoId);
  const title = typed ?? (looked?.kind === "title" ? looked.title : looked?.kind === "none" ? TITLE_MISS : null);

  // ON CONFLICT rather than a pre-check: the unique index on video_id is the
  // real guard, and a check-then-insert would race two mods adding at once.
  const { rows } = await pool.query(
    `INSERT INTO ${TABLE} (video_id, title, priority, added_by)
     VALUES ($1, $2, COALESCE((SELECT MAX(priority) FROM ${TABLE}), 0) + 1, $3)
     ON CONFLICT (video_id) DO NOTHING
     RETURNING id, video_id, title, priority`,
    [videoId, title, me]
  );
  if (rows.length === 0) {
    return Response.json({ error: "That video is already in the playlist" }, { status: 409 });
  }
  return Response.json(shown(rows[0]));
}

export async function DELETE(req: NextRequest) {
  const me = await requireMod();
  if (me instanceof Response) return me;

  const body = await req.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isInteger(id)) {
    return Response.json({ error: "id (integer) required" }, { status: 400 });
  }
  const { rows } = await pool.query(
    `DELETE FROM ${TABLE} WHERE id = $1 RETURNING video_id`,
    [id]
  );
  if (rows.length === 0) {
    return Response.json({ error: `No loop video with id ${id}` }, { status: 404 });
  }
  return Response.json({ removed: rows[0].video_id });
}

export async function PATCH(req: NextRequest) {
  const me = await requireMod();
  if (me instanceof Response) return me;

  const body = await req.json().catch(() => ({}));
  if (!Array.isArray(body.order)) {
    return Response.json({ error: "order (array of ids) required" }, { status: 400 });
  }
  const ids = (body.order as unknown[]).map(Number).filter(Number.isInteger);
  if (ids.length === 0) {
    return Response.json({ error: "order must be a non-empty array of ids" }, { status: 400 });
  }

  await reorderByPriority(pool, TABLE, ids);

  const { rows } = await pool.query<LoopRow>(
    `SELECT id, video_id, title, priority FROM ${TABLE} ORDER BY priority ASC`
  );
  return Response.json({ videos: rows.map(shown) });
}
