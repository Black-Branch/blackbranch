// The room's GIF settings (site.chat_settings, v199), set on Admin Panel › Platforms › Emotes: who may
// send a GIF (off | subscribers | everyone; off also leaves every GIF in chat as its text), the
// seconds between one person's GIFs, and the highest content rating a GIF search may return.
// Read and written by GET/POST /api/admin/chat/gifs (admins only); whatever changed is told to
// stream-api, whose `chat_settings` frame moves every open chat.
import type { Pool } from "pg";

export type GifMode = "off" | "subscribers" | "everyone";
const MODES: readonly GifMode[] = ["off", "subscribers", "everyone"];
export const isGifMode = (v: unknown): v is GifMode => MODES.includes(v as GifMode);

export type GifRating = "g" | "pg" | "pg-13" | "r";
const GIF_RATINGS: readonly GifRating[] = ["g", "pg", "pg-13", "r"];
export const GIF_GAP_MAX = 3600;
export type GifSettings = { gifMode: GifMode; gifGapSeconds: number; gifRating: GifRating };

export const isGifRating = (v: unknown): v is GifRating => GIF_RATINGS.includes(v as GifRating);

export async function readGifSettings(pool: Pick<Pool, "query">): Promise<GifSettings> {
  const { rows } = await pool.query<{ gif_mode: string; gif_gap_seconds: number; gif_rating: string }>(
    `SELECT gif_mode, gif_gap_seconds, gif_rating FROM site.chat_settings WHERE id = 1`);
  const r = rows[0];
  return {
    gifMode: isGifMode(r?.gif_mode) ? r.gif_mode : "subscribers",
    gifGapSeconds: r?.gif_gap_seconds ?? 30,
    gifRating: isGifRating(r?.gif_rating) ? r.gif_rating : "pg",
  };
}

/** A partial change, checked whole before anything is written: { ok, change } or { ok: false, error }. */
export function parseGifSettings(body: unknown): { ok: true; change: Partial<GifSettings> } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const change: Partial<GifSettings> = {};
  if (b.gifMode !== undefined) {
    if (!isGifMode(b.gifMode)) return { ok: false, error: "bad_gif_mode" };
    change.gifMode = b.gifMode;
  }
  if (b.gifGapSeconds !== undefined) {
    const n = Number(b.gifGapSeconds);
    if (!Number.isInteger(n) || n < 0 || n > GIF_GAP_MAX) return { ok: false, error: "bad_gif_gap" };
    change.gifGapSeconds = n;
  }
  if (b.gifRating !== undefined) {
    if (!isGifRating(b.gifRating)) return { ok: false, error: "bad_gif_rating" };
    change.gifRating = b.gifRating;
  }
  if (!Object.keys(change).length) return { ok: false, error: "no_change" };
  return { ok: true, change };
}

/** Writes the change (the one row is made if missing) and answers the settings as stored. */
export async function saveGifSettings(pool: Pick<Pool, "query">, change: Partial<GifSettings>, by: string): Promise<GifSettings> {
  await pool.query(
    `INSERT INTO site.chat_settings (id, gif_mode, gif_gap_seconds, gif_rating, updated_by, updated_at)
     VALUES (1, COALESCE($1, 'subscribers'), COALESCE($2::int, 30), COALESCE($3, 'pg'), $4, now())
     ON CONFLICT (id) DO UPDATE SET
       gif_mode = COALESCE($1, site.chat_settings.gif_mode),
       gif_gap_seconds = COALESCE($2::int, site.chat_settings.gif_gap_seconds),
       gif_rating = COALESCE($3, site.chat_settings.gif_rating),
       updated_by = $4, updated_at = now()`,
    [change.gifMode ?? null, change.gifGapSeconds ?? null, change.gifRating ?? null, by]);
  return readGifSettings(pool);
}
