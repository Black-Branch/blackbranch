// Where THIS viewer was in the community fallback playlist (task 84, k: "it should know what video
// and at what point you are at in the playlist"). A per-viewer convenience, so browser storage:
// read and written through safeLocalStorage, which turns a blocked or missing store into "nothing
// saved" and a no-op — the player then simply starts at the top, as before.
import { lsGetJSON, lsSet } from "./safeLocalStorage.ts";
import type { LoopPosition } from "./loopPlaylist.ts";

/** The browser-storage key.
 *  @test-only fallbackPlaylist.test.ts writes junk under it; this file's own readers use it directly */
export const LOOP_RESUME_KEY = "community_loopResume";

const shaped = (v: unknown): v is LoopPosition => {
  const o = v as LoopPosition | null;
  return !!o && typeof o.id === "string" && /^[A-Za-z0-9_-]{6,15}$/.test(o.id) && typeof o.t === "number" && Number.isFinite(o.t)
    && Array.isArray(o.list) && o.list.length <= 500 && o.list.every((x) => typeof x === "string");
};

/** The viewer's last position, or null (none, unreadable, or not ours). */
export function readLoopResume(): LoopPosition | null {
  const v = lsGetJSON<unknown>(LOOP_RESUME_KEY, null);
  return shaped(v) ? v : null;
}

/** Remember the video and the second it is at, with the list it came from. */
export function saveLoopResume(p: LoopPosition): void {
  if (!shaped(p)) return;
  const d = typeof p.d === "number" && Number.isFinite(p.d) && p.d > 0 ? Math.floor(p.d) : undefined;
  lsSet(LOOP_RESUME_KEY, JSON.stringify({ id: p.id, t: Math.max(0, Math.floor(p.t)), list: p.list, ...(d ? { d } : {}) }));
}
