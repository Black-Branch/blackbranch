// What the in-house player tells the error sink when it stalls or reconnects.
// Pure — no DOM, no RTCPeerConnection — so the shape is unit-testable; the
// player only gathers the inputs. One row per EVENT, never a periodic sample:
// a player that stalls and recovers silently leaves no trace, and the fix for
// "we can't tell" is a row at each decision.
//
// "One row per event" is a claim about the SINK, not just this file: the
// message returned here embeds `attempt=`/`node=`, and `stack` is
// `JSON.stringify` of the whole input (counters included), not a real stack
// trace. app/lib/errorFingerprint.ts's `source === "player"` branch hashes
// that message+stack VERBATIM rather than normalizing them the way every
// other source is — normalizing would strip the digits this file relies on
// to keep distinct events distinct, and every player row of one reason+state
// would collapse onto a single fingerprint.
// No "ended": since 2026-10-31 a track the node ends is a reconnect
// ("track-ended"), and the site's liveness says when the stream is over.
// "busy" = a 429 from the relay: the player waits Retry-After and tries again.
// "auto-compat" = a first connect on a mount that never played failed where it
// would have shown the "can't connect" panel, and the player went to
// Compatibility mode by itself instead (its own message, counted apart from
// "failed"). Its reason names the rule: the first-connect move carries the
// failure's own reason (watchdog, state:failed, grace-expired); the move after a
// run of connections that played and failed soon after says "short-lived:<n>".
export type PlayerEventKind = "reconnect" | "failed" | "busy" | "auto-compat";

/** An attempt still negotiating after this long ran on a frozen page: no timer
 *  of the player's allows it (the longest deadline is seconds). Its row would
 *  date a decision to a page that was not running; the next attempt reports
 *  its own outcome. A connection that reached media is not judged by this: it
 *  can play for hours before it drops. */
const STALE_ATTEMPT_MS = 60_000;

export function attemptTooOldToReport(s: { phase: Phase; elapsedMs: number }): boolean {
  return s.phase !== "media" && s.elapsedMs > STALE_ATTEMPT_MS;
}

/** Counts of the ICE candidate kinds gathered so far, keyed "<type>/<protocol>"
 *  (host, srflx, prflx, relay; udp, tcp). Counts only: an address, a port or a
 *  foundation never leaves the browser, and a value outside those lists counts
 *  as "other", so nothing free-form reaches the row. */
type CandidateCounts = { local: Record<string, number>; remote: Record<string, number> };

const CANDIDATE_TYPES = ["host", "srflx", "prflx", "relay"];
const CANDIDATE_PROTOCOLS = ["udp", "tcp"];

export function readCandidateCounts(reports: Iterable<unknown>): CandidateCounts {
  const out: CandidateCounts = { local: {}, remote: {} };
  for (const r of reports) {
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    const side = rec.type === "local-candidate" ? out.local : rec.type === "remote-candidate" ? out.remote : null;
    if (!side) continue;
    const type = CANDIDATE_TYPES.includes(rec.candidateType as string) ? (rec.candidateType as string) : "other";
    const protocol = CANDIDATE_PROTOCOLS.includes(rec.protocol as string) ? (rec.protocol as string) : "other";
    const key = `${type}/${protocol}`;
    side[key] = (side[key] ?? 0) + 1;
  }
  return out;
}

/** How far the attempt had got (whepEscalation.ts NegotiationPhase): "signal"
 *  = the offer was out and our own site had not answered, "connect" = answered
 *  but the media path never came up, "media" = it was playing. With the relay's
 *  journal lines ("[whep] slow answer" / "viewer gave up") this is what tells
 *  the node from the viewer's network without guessing. */
type Phase = "ice" | "signal" | "connect" | "media";

type InboundVideoCounters = {
  freezeCount: number | null;
  totalFreezesDuration: number | null;
  totalPausesDuration: number | null;
  packetsLost: number | null;
  nackCount: number | null;
  pliCount: number | null;
  jitter: number | null;
  framesDecoded: number | null;
  framesDropped: number | null;
};

const COUNTER_KEYS: ReadonlyArray<keyof InboundVideoCounters> = [
  "freezeCount", "totalFreezesDuration", "totalPausesDuration", "packetsLost",
  "nackCount", "pliCount", "jitter", "framesDecoded", "framesDropped",
];

/** The browser's own video receive counters. A field the browser does not
 *  expose reads back as null — a 0 there would claim "no freezes" on Firefox,
 *  which simply does not count them. */
export function readInboundVideoCounters(reports: Iterable<unknown>): InboundVideoCounters {
  const out = Object.fromEntries(COUNTER_KEYS.map((k) => [k, null])) as InboundVideoCounters;
  for (const r of reports) {
    if (!r || typeof r !== "object") continue;
    const rec = r as Record<string, unknown>;
    if (rec.type !== "inbound-rtp" || rec.kind !== "video") continue;
    for (const k of COUNTER_KEYS) {
      const v = rec[k];
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    break;
  }
  return out;
}

export function buildPlayerEvent(input: {
  kind: PlayerEventKind;
  reason: string;
  connectionState: string;
  iceConnectionState: string;
  attempt: number;
  node: string | null;
  mode: "webrtc" | "hls";
  phase: Phase;
  /** ms since this attempt started — in the payload only, so it does not
   *  split one decision's message into a new row per millisecond. */
  elapsedMs: number;
  counters: InboundVideoCounters | null;
  /** Candidate kinds gathered so far — on "failed" and "auto-compat" rows, in the payload only. */
  candidates?: CandidateCounts | null;
  /** The page was hidden at the moment of the decision (" page=hidden"). */
  hiddenNow?: boolean;
  /** The page changed visibility at some earlier moment of this attempt, so it was hidden for part
   *  of it (" page=hidden-earlier" when it is visible now). On a 40-minute connection one tab
   *  switch sets this and not hiddenNow, so the read can tell the two apart. Both absent or false
   *  leave the message exactly as before. */
  hiddenEarlier?: boolean;
  /** On "reconnect" and "auto-compat" rows: the short-lived run after this decision
   *  (whepEscalation.ts shortLivedVerdict) and the transport the viewer stored, if any
   *  (" run=<n> chosen=<webrtc|hls|none>"). Absent leaves the message as before. */
  run?: number;
  chosen?: "webrtc" | "hls" | null;
}): { message: string; stack: string } {
  const page = input.hiddenNow ? " page=hidden" : input.hiddenEarlier ? " page=hidden-earlier" : "";
  const runPart = input.run === undefined ? "" : ` run=${input.run} chosen=${input.chosen ?? "none"}`;
  const message =
    `player ${input.kind}: ${input.reason} — pc=${input.connectionState}/${input.iceConnectionState}` +
    ` phase=${input.phase} attempt=${input.attempt} node=${input.node ?? "?"}` + runPart + page;
  return { message, stack: JSON.stringify(input) };
}
