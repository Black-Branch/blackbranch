// The community fallback playlist's embed URL and where in it a viewer resumes.
//
// Deliberately a standalone module with NO imports. `node --test` resolves this
// file directly, and Node's ESM loader cannot follow the extensionless imports
// that streamView.ts (this function's natural home) carries — a lib that pulls
// one in silently loses its whole test suite. Hence the structural param types
// instead of importing LoopVideo.

/**
 * Embed URL that loops the whole fallback playlist — no YouTube API, no quota.
 *
 * The rule the embed player enforces, measured in a real browser (task 84, 2026-11-17, the IFrame
 * API's getPlaylist() on the embed itself): `playlist=` IS the playlist. The id in the PATH only
 * says which entry to show first; an id that is not also in `playlist=` is dropped. So the whole
 * list goes in `playlist=`, in order, and the path names the first entry. Before, `playlist=` held
 * only the REST (an older embed's rule, "or the first plays twice"): with two videos the embed's
 * list was the second alone — the first never played, the second looped, and the player's own
 * previous button reloaded it. With one video the list was that video, which is why one worked.
 * `loop=1` wraps from the last entry to the first.
 *
 * `start` (whole seconds, the first entry only) resumes a viewer where they left off
 * (loopResume.ts). Returns null for an empty list, so the caller renders nothing rather than a
 * malformed embed.
 */
export function loopPlaylistSrc(videos: { video_id: string }[], opts: { start?: number } = {}): string | null {
  const ids = videos.map((v) => v.video_id).filter(Boolean);
  const first = ids[0];
  if (!first) return null;
  const start = Math.floor(opts.start ?? 0);
  // The tail is written as a literal, not imported: this module keeps ZERO
  // imports on purpose (see the header) so `node --test` can resolve it.
  // playerApiReach.test.ts asserts it still equals playerSource.ts's
  // YT_EMBED_PARAMS.
  return (
    `https://www.youtube.com/embed/${first}` +
    `?autoplay=1&playsinline=1&rel=0&iv_load_policy=3&enablejsapi=1&mute=1&loop=1&playlist=${ids.join(",")}` +
    (start > 0 ? `&start=${start}` : "")
  );
}

/** Where a viewer was in the playlist: the video, how far in, and the list as it was then (so a
 *  video removed since can hand over to the one after it). */
export type LoopPosition = { id: string; t: number; list: string[]; /** that video's length, when known */ d?: number };

/**
 * The list to play and where to start, from the viewer's last position. The order is the
 * playlist's own, rotated so the video they were on comes first (the embed loops, so a rotation is
 * the same cycle). That video removed since: the next one after it in the list they had that is
 * still there, from its start. Nothing saved, or nothing of it left: the playlist from the top.
 * A position within the last few seconds of a video starts the next one instead.
 */
export function resumePlan(ids: string[], saved: LoopPosition | null): { order: string[]; start: number } {
  const top = { order: ids, start: 0 };
  if (!saved || ids.length === 0) return top;
  const rotate = (at: number) => [...ids.slice(at), ...ids.slice(0, at)];
  const at = ids.indexOf(saved.id);
  if (at >= 0) {
    const t = Number.isFinite(saved.t) && saved.t > 0 ? Math.floor(saved.t) : 0;
    if (typeof saved.d === "number" && Number.isFinite(saved.d) && saved.d > 0 && saved.d - t < 5) return { order: rotate((at + 1) % ids.length), start: 0 };
    return { order: rotate(at), start: t };
  }
  const was = Array.isArray(saved.list) ? saved.list.indexOf(saved.id) : -1;
  if (was < 0) return top;
  for (let k = 1; k <= saved.list.length; k++) {
    const next = saved.list[(was + k) % saved.list.length];
    const i = next === undefined ? -1 : ids.indexOf(next);
    if (i >= 0) return { order: rotate(i), start: 0 };
  }
  return top;
}
