// Where a person was in a past stream, kept on the device: the 20 streams watched last, each with
// the moment reached in the stream's own time (so it holds whichever platform's recording plays).
// PastStreamPlayer writes it as it plays and when the page is left, and reads it once to start.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { lsGet, lsSet } from "./safeLocalStorage.ts";

const KEY = "replay_positions";
/** @test-only withPosition in this file applies it; the test pins the cap
 *  How many streams are remembered; the one watched longest ago is dropped. */
export const KEPT = 20;
/** @test-only startFor in this file applies it; the test pins the margin
 *  A place this close to the end is a stream watched to its end: it starts again from 0. */
export const NEAR_END_S = 30;

type Entry = [streamId: string, t: number];

function read(raw: string | null): Entry[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((e): e is Entry => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "number" && Number.isFinite(e[1]));
  } catch { return []; }
}

/** @test-only rememberPosition in this file is the production caller; the test drives the list alone
 *  The list with `streamId` at `t`, first, and no more than KEPT long. */
export function withPosition(raw: string | null, streamId: string, t: number): string {
  const rest = read(raw).filter(([id]) => id !== streamId);
  return JSON.stringify([[streamId, Math.max(0, Math.round(t))], ...rest].slice(0, KEPT));
}

/** @test-only resumeAt in this file is the production caller; the test drives each branch alone
 *  Where a stream opens: the address's `?t=`, else the place remembered (unless it is within
 *  NEAR_END_S of `end`, where its recordings end), else 0. */
export function startFor(raw: string | null, streamId: string, end: number, t: number | null): number {
  if (t !== null) return t;
  const kept = read(raw).find(([id]) => id === streamId)?.[1] ?? 0;
  return kept > 0 && kept < end - NEAR_END_S ? kept : 0;
}

export function rememberPosition(streamId: string, t: number): void {
  lsSet(KEY, withPosition(lsGet(KEY), streamId, t));
}

/** `end`: where the stream's recordings end on the timeline played (PastStreamPlayer). */
export function resumeAt(streamId: string, end: number, t: number | null): number {
  return startFor(lsGet(KEY), streamId, end, t);
}
