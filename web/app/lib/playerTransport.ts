// The viewer's remembered transport for the in-house player.
//
// WRITTEN ONLY BY A DELIBERATE CLICK. This is the NO AUTOMATIC DEMOTION rule
// (see StreamplaceThinPlayer.tsx) applied to a persisted key rather than around
// it. The damage an automatic fallback ladder does is not that it switches
// transport — it is that it writes a PERSISTED preference on a transient error,
// so one blip strands a viewer for every future session. Exactly two call sites
// write here, both of them a button the viewer pressed: switchToHls and
// retryLowLatency. No failure path, no watchdog, no escalation. (The one
// automatic move, below, is kept for the tab's session in its own key.)
//
// Not a settingsRegistry entry: this is player-local state set from the control
// bar, like player_volume and player_live_source, neither of which is in the
// registry. No prepaint mirror, so check-prepaint.mjs is unaffected.

export type Transport = "webrtc" | "hls";

export const TRANSPORT_KEY = "player_transport";

const TRANSPORTS: readonly Transport[] = ["webrtc", "hls"];

/** Validate a stored value. Null means absent or junk — the caller defaults. */
export function parseTransport(stored: string | null): Transport | null {
  return (TRANSPORTS as readonly string[]).includes(stored ?? "") ? (stored as Transport) : null;
}

// THE PLAYER'S OWN CHOICE, FOR THIS TAB ONLY (2026-12-09). A viewer who has
// never chosen a transport, whose very first connect fails where it would have
// shown "can't connect", is moved to Compatibility mode by the player once. That
// choice is never written to TRANSPORT_KEY above: it lives in sessionStorage, so
// it lasts while this tab does (a fold and unfold, a source switch) and is gone
// on the next visit, which tries low latency again. A choice the viewer made
// (TRANSPORT_KEY) always wins over it, and either click clears it.
const AUTO_TRANSPORT_KEY = "player_transport_auto";

function tabStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try { return window.sessionStorage; } catch { return null; }
}

/** The transport the player chose by itself in this tab, or null. */
export function readAutoTransport(): Transport | null {
  try { return parseTransport(tabStorage()?.getItem(AUTO_TRANSPORT_KEY) ?? null); } catch { return null; }
}

export function rememberAutoTransport(t: Transport): void {
  try { tabStorage()?.setItem(AUTO_TRANSPORT_KEY, t); } catch { /* unavailable — this mount still switches */ }
}

export function forgetAutoTransport(): void {
  try { tabStorage()?.removeItem(AUTO_TRANSPORT_KEY); } catch { /* unavailable — ignore */ }
}
