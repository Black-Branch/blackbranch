// The two media relays' gates (app/api/matrix/media/gif and app/api/matrix/media/[...path]):
// their limits and the address key, in one place so relayFairness.test.ts runs the real numbers.
// Relative imports, so node --test can load it.

import { createFairGate, type FairGateOpts } from "./concurrencyGate.ts";
import { ipKey } from "./rateLimit.ts";

/** The GIF relay needs no sign-in. One caller holds a third of the 12 slots; the rest of its
 *  requests wait on its own share of the queue, sized for a 200-row room of GIFs all preloading
 *  at once (four transfers already fill the home uplink, so one viewer is not slowed). The last
 *  four slots are kept for callers holding none, so callers that hold on cannot fill them. The
 *  site-wide queue (300) is the old 100 three times over: a few viewers' rooms loading at once.
 *  @test-only exported so relayFairness.test.ts runs the flood against these exact limits; gifGate below is the route's. */
export const GIF_GATE: FairGateOpts = { maxConcurrent: 12, maxQueued: 300, maxWaitMs: 30_000, perKey: { maxConcurrent: 4, maxQueued: 200 }, reserveForNew: 4 };

/** The Matrix media relay: avatars, pictures, files. Keyed by account AND address. */
const MEDIA_GATE: FairGateOpts = { maxConcurrent: 24, maxQueued: 600, maxWaitMs: 30_000, perKey: { maxConcurrent: 8, maxQueued: 300 }, reserveForNew: 8 };

export const gifGate = createFairGate(GIF_GATE);
export const mediaGate = createFairGate(MEDIA_GATE);

/** The caller's address for these gates: ipKey's, except that IPv6 is one key per /56 — the
 *  smallest block a home line is commonly given, so one household cannot be hundreds of callers.
 *  (ipKey's own /64 stays for its other callers.) */
export function relayAddressKey(req: Request, env: Record<string, string | undefined> = process.env): string {
  const k = ipKey(req, env);
  const m = /^ip:([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4}):([0-9a-f]{1,4})::\/64$/.exec(k);
  if (!m) return k;
  return `ip:${m[1]}:${m[2]}:${m[3]}:${(parseInt(m[4]!, 16) & 0xff00).toString(16)}::/56`;
}
