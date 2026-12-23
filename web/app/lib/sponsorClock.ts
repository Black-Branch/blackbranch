// Fund the Night: the shape of the sponsor pool, split out of useSponsorState.ts (a "use client"
// hook file) so plain modules and tests can import the type.

/** One row of stream-api's `sponsorState` frame (sponsors.js `buildFrame()`). */
export type Sponsor = {
  name: string;
  /** Other names this person was credited under — the platform donation name
   *  when `name` is their site display name (see wsFrames.ts). Optional: an
   *  older frame shape omits it. */
  aliases?: string[];
  weightPct: number;
  clockRemainSec: number;
  /** Current badge window length (see wsFrames.ts). */
  clockTotalSec: number;
};
