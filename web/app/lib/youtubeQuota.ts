// YouTube's word that the day's allowance is spent, remembered until midnight Pacific time. The
// allowance is the site's Google project's: chat copies to YouTube and the Stream info card draw
// from the same 10,000 units. Only the card reads this latch, to say so and not send; chat copies
// are not changed by it. Per process, so a restart forgets it — YouTube says it again on the
// next call, and that latches it again.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { nextPacificMidnight } from "./streamInfo.ts";

export type QuotaLatch = { note(): void; spentUntil(): number | null };

/** A latch over its own clock.
 *  @test-only exported so the restart test drives two latches on its own clock; the product reaches it only through `youtubeQuota` below. */
export function createQuotaLatch(clock: () => number): QuotaLatch {
  let until: number | null = null;
  return {
    note() { until = nextPacificMidnight(clock()); },
    spentUntil() { return until !== null && clock() < until ? until : null; },
  };
}

// One per process, whichever route bundle loads this module first.
const holder = globalThis as unknown as { __bbYoutubeQuota?: QuotaLatch };
export const youtubeQuota: QuotaLatch = (holder.__bbYoutubeQuota ??= createQuotaLatch(Date.now));
