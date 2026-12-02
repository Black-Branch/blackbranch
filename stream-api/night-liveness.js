// ── Fund the Night: liveness pause (sustained, retroactive) ────────────────
//
// A night's `remaining_sec` is a countdown of STREAMED time, but timer.js has
// no way to know the stream actually dropped — its clock just keeps walking
// the ember forward every real second, live or not (that is what "running"
// means). Left alone, an outage during an active night silently spends funded
// time nobody watched: an hour offline is an hour of the frontier burned for
// nothing.
//
// This module is the watchdog. It polls the SAME liveness the site's
// `/stream/current` reads (index.js wires `getLive` from `lifecycle.liveState`
// plus a fallback query — see index.js's night-liveness wiring for exactly
// which anchor it uses and why), and on a SUSTAINED drop calls
// `timer.pauseRetroactive(sinceMs)` — not `control('pause')` — so the clock is
// corrected back to the last provably-live instant rather than frozen wherever
// it happens to sit after the debounce window also burned unpaid.
//
// ── The debounce ─────────────────────────────────────────────────────────
// A single missed poll is not an outage — it is network jitter, a slow query,
// a viewer-count platform hiccup. Only a liveness read that stays down for
// `debounceMs` (default 2 min, vs. a 30s poll) triggers a pause. Anything
// shorter is a FLAP: this module must not touch the timer for one at all —
// no pause, no resume, because it never paused in the first place.
//
// ── The anchor floor ─────────────────────────────────────────────────────
// One outage can produce TWO sustained-outage decisions if anything resumes
// the clock in between (a mod pressing Play while the stream is still down).
// `lastLiveMs` does not move while the stream is down, so the second decision
// would re-anchor on the first one's instant and refund the same stretch
// twice. Two guards stop that: timer.js bounds every refund by how long the
// clock has RUN since its last start (`runningSinceMs`, saved with the timer so
// it holds across a restart), and every anchor is floored at this module's own
// last pause — see `pauseAnchorMs` (in memory; the timer's bound is the one
// that survives a restart).
//
// ── Hand pause vs. liveness pause: two owners, one lock ─────────────────────
// A night can also be paused by hand (the Mod Panel, `/timer pause`); since
// 2026-11-24 nothing else pauses a night (the OBS pause scene only pauses the
// plain countdown, timer.js applyScene). That pause and this one must never
// fight. The owner of a pause is saved WITH the timer (`timer.pauseOwner()`,
// the row's `paused_by`), so it survives a restart:
//   • this module only ever calls `timer.control('play')` to resume, and only
//     when the owner is 'liveness' — a hand-paused night is left exactly alone
//     in both directions: liveness will not pause an already-paused clock
//     further, and will not resume one it did not stop.
//   • a hand pause pressed while liveness holds the night takes the pause over
//     (timer.js control), so the stream coming back does not resume it.
//   • `running: false` alone cannot tell the two apart, which is why the owner
//     (not `timer.snapshot().running`) is what gates the resume call.
//
// ── Arming: an outage needs a stream that WAS live ───────────────────────
// Not-live is not the same thing as an outage. A night the stream has never
// been live during — testing off-air, a pre-show start before stream-ingest has
// opened the session, an ingest that is simply down — has nothing to refund,
// and the fallback anchor would be the last proof of life of some EARLIER
// session. That anchor is older than the whole running stretch, so
// `pauseRetroactive` would hand back the entire stretch — ember to 0, clock to
// its seed, paused — minutes after every press of play, which reads as the
// timer resetting itself. The rule: the watchdog ARMS only on proof of life
// INSIDE this night —
// a live read seen by this process since `night.startedAtMs`, or a DB anchor
// (`lastLiveMs`) at or after it — and is inert before that. A new night (a new
// `startedAtMs`) disarms; the previous night's proof does not carry over.
//
// ── Across a restart: the gap since the last proof of life ────────────────
// A running night counts the time stream-api was down (timer.js init): a
// deploy restart must not move the night's end. Viewer snapshots, the proof the
// stream is on the air, reach the database ONLY through stream-api's own
// POST /viewer-snapshot (lifecycle.js; stream-ingest's poller posts one a
// minute while live, with no database access, no queue and no retry). So while
// stream-api is down no proof is written, and the newest proof at a load is the
// last one this service took before it stopped (`lastProofBefore`, read for the
// running night only: at or after its start). The rule:
//   • a gap of up to 10 minutes since that proof stands (lifecycle.js
//     HEARTBEAT_MS, the window a stream counts as live by): a restart or a
//     crash while live does not move the night's end.
//   • a longer gap is given back from the last proof (timer.settleDowntime):
//     nobody could pay and nothing was shown for that time. The clock keeps
//     running; if the stream is still down the ordinary debounce below pauses
//     it, and only the time since the load can come back then (timer.js
//     restarts the stretch at the load). A machine off for hours: those hours
//     are given back. A stream that stayed live through a long stream-api
//     outage is given back too: nothing here can tell it from a dark one.
//   • no proof inside the night (the arming rule below): nothing to give back,
//     exactly as while stream-api runs. The known edge: a night whose stream-api
//     died within its first minute, before the first snapshot, has no proof, so
//     the whole outage stays counted; if the stream is live again at the
//     restart, the ordinary debounce never pauses it either: those hours stay
//     spent. Rare (it needs a stop inside a night's first minute) and kept.
//   • the proof unreadable: nothing is decided, and the watchdog does nothing
//     else until it can read it (a refund from the ordinary path first would
//     pay the same stretch twice). The timer holds its outputs meanwhile, for a
//     bounded wait (timer.js OUTPUT_HOLD_MS), then shows the clock as loaded.
//
// ── The fail-safe ────────────────────────────────────────────────────────
// `getLive()` reads the database. A database that is unreachable is NOT
// evidence the stream is down — it is evidence nothing is known — and pausing
// a running night on "I don't know" would freeze a perfectly healthy stream
// the moment Postgres hiccups. So an error or a nullish/malformed result is
// its own state, UNKNOWN: no action, and the pending debounce is thrown away
// (a stretch of unknown-state ticks must not silently count toward a real
// outage once the DB comes back — that would pause on the FIRST fresh
// not-live read, when in fact only a few seconds of PROVEN outage have
// elapsed since the query started working again).

'use strict';

// The viewer poller (stream-ingest) posts one viewer snapshot a minute while
// live, and stream-api writes it as a `stream.viewer_snapshots` row; the arming
// rule in tick() reads that anchor with this much slack.
const SNAPSHOT_GRANULARITY_MS = 90_000;
const { HEARTBEAT_MS } = require('./lifecycle');

/**
 * The proof of life across a restart (module header): the newest viewer snapshot recorded at or
 * before `toMs` and at or after `sinceMs` (the night's start), as ms; null when there is none.
 * Time-bounded, not stream-bounded: every snapshot inside the night is proof the stream was on
 * the air during it, whichever session wrote it.
 */
function proofReader(pool) {
  return async (toMs, sinceMs) => {
    const r = await pool.query(
      `SELECT MAX(recorded_at) AS at FROM stream.viewer_snapshots
        WHERE recorded_at <= $1 AND recorded_at >= $2`,
      [new Date(toMs), new Date(sinceMs)]);
    const at = r.rows[0]?.at;
    return at ? new Date(at).getTime() : null;
  };
}

function createNightLiveness({
  timer, getLive, lastProofBefore = async () => null,
  intervalMs = 30_000, debounceMs = 120_000, nowFn = Date.now,
} = {}) {
  let handle = null;
  let debounceStartMs = null; // set the tick a not-live read is first seen; null = no outage in progress
  // True while THIS module holds the clock paused. Read from the timer, where it
  // is saved, so a restart does not orphan the pause (the night would otherwise
  // stay frozen after the stream came back, until someone pressed Play).
  const pausedByLiveness = () => timer.pauseOwner() === 'liveness';
  // The moment THIS module last paused, and a FLOOR under every later
  // anchor. `lastLiveMs` cannot move while the stream is still down — it is the
  // same instant on every poll of one outage — so anything that resumes the
  // clock mid-outage (a mod pressing Play) sets up a SECOND sustained-outage
  // decision that would hand `pauseRetroactive` the anchor it was already paid
  // against, and the same stretch would be refunded twice: the ember rolls
  // backward past truth, fabricating funded time on air. Nothing before this
  // module's own last pause can still be owed. Cleared on a live read, because
  // once the stream is provably back the next outage is a new debt with its own
  // honest anchor. In memory only: after a restart timer.js's own bound (the
  // refund never exceeds what the clock ran since its last start) does this job.
  let pauseAnchorMs = null;
  let unknownLogged = false; // log-once latch for the getLive()-failed state (not per tick)
  // The `night.startedAtMs` of the night during which this process last read
  // `live: true`; null = none. One half of the arming rule (module header) —
  // the half that covers a drop inside a night's first minute, before the
  // viewer poller has written a snapshot newer than the night itself.
  let liveSeenNightMs = null;
  let offAirLogged = false; // log-once latch for the disarmed (never-live) state, per night

  function onUnknown(err) {
    // Fail-safe: an unreadable liveness signal must never be treated as "not
    // live", and any debounce in progress is abandoned rather than merely
    // paused — see the module header. A running night is left running.
    debounceStartMs = null;
    if (!unknownLogged) {
      unknownLogged = true;
      console.warn(
        `[night-liveness] getLive() ${err ? `threw: ${err.message}` : 'returned an invalid result'}` +
        ' — holding, not pausing (fail-safe)'
      );
    }
  }

  // One settle at a time: the boot's call (index.js) and a tick can overlap.
  let settling = null;
  /**
   * Check the time a running night counted while stream-api was down against
   * the proof the stream was on the air (module header). Returns true once
   * there is nothing left to settle.
   */
  function settleDowntime() {
    if (!timer.downtime()) return Promise.resolve(true);
    if (!settling) {
      settling = (async () => {
        const d = timer.downtime();
        if (!d) return;
        const startedAtMs = timer.snapshot().night.startedAtMs ?? null;
        const downSec = Math.round((d.toMs - d.fromMs) / 1000);
        if (startedAtMs == null) { // only a hand-edited row: disarmed, as in tick()
          timer.settleDowntime(null);
          console.log(`[night-liveness] the ${downSec}s stream-api was down count: the night has no start to read proof from`);
          return;
        }
        let proofMs;
        try {
          const p = await lastProofBefore(d.toMs, startedAtMs);
          proofMs = p == null ? null : Number(p);
          if (proofMs != null && !Number.isFinite(proofMs)) throw new Error('an invalid result');
        } catch (e) {
          console.warn(`[night-liveness] proof of life for the time stream-api was down: ${e.message} — holding, retrying on the next poll`);
          return;
        }
        if (!timer.downtime()) return; // ended or replaced while the read was out
        // This night's proof only (the reader is bounded by the start; checked again here, so a
        // reader that ignores the bound cannot arm the check on a previous stream's snapshot).
        const armed = proofMs != null && proofMs >= startedAtMs;
        if (!armed || d.toMs - proofMs <= HEARTBEAT_MS) {
          timer.settleDowntime(null);
          console.log(`[night-liveness] the ${downSec}s stream-api was down count: ` +
            (armed ? 'the stream was on the air up to the restart' : 'the stream has not been live during this night'));
          return;
        }
        const before = timer.snapshot().night.elapsedSec;
        timer.settleDowntime(proofMs);
        console.log(`[night-liveness] no proof the stream was on the air for the last ${Math.round((d.toMs - proofMs) / 1000)}s ` +
          `before the restart: gave back ${before - timer.snapshot().night.elapsedSec}s`);
      })().finally(() => { settling = null; });
    }
    return settling.then(() => !timer.downtime());
  }

  async function tick() {
    if (!(await settleDowntime())) return;
    const before = timer.snapshot();
    if (!before.night.active) {
      // Nothing to protect. Also clears state scoped to "this night". (The
      // pause owner lives in the timer: a new night starts running with none.)
      debounceStartMs = null;
      pauseAnchorMs = null;
      liveSeenNightMs = null;
      offAirLogged = false;
      return;
    }

    // A timer that isn't running and that WE didn't stop is paused by hand —
    // leave it alone in both directions, and skip the liveness read entirely:
    // with `running` false and the owner not 'liveness', neither branch below
    // can act on whatever `getLive()` would say, so there is nothing to spend a
    // DB round trip finding out.
    if (!before.running && !pausedByLiveness()) {
      debounceStartMs = null;
      return;
    }

    let result;
    try {
      result = await getLive();
    } catch (e) {
      onUnknown(e);
      return;
    }
    if (result == null || typeof result.live !== 'boolean') {
      onUnknown(null);
      return;
    }
    unknownLogged = false; // a known read clears the log-once latch for the next failure
    const { live, lastLiveMs } = result;

    // RE-SAMPLE. `before` was read BEFORE the `await` above suspended this
    // function — a real `getLive()` is a DB round trip, and anything can
    // happen to the timer while this function is off the stack: in
    // particular, a mod can press Pause, or end the night. Every decision from
    // here on must act on what the timer is doing NOW, not on `before`.
    // Without this, a hand pause landing mid-poll lets a sustained-outage
    // decision that was only true at tick-START fire `pauseRetroactive` on a
    // timer the owner already stopped — wrongly claiming liveness ownership
    // (and later resuming OVER his pause), and (see timer.js's own not-running
    // guard) asking for a refund against an `elapsedSec` that has sat frozen
    // since the pause landed, which would grow with however long this tick took
    // rather than with any real outage.
    const now = timer.snapshot();
    if (!now.night.active) {
      // the night ended while this tick was waiting on getLive()
      debounceStartMs = null;
      pauseAnchorMs = null;
      liveSeenNightMs = null;
      offAirLogged = false;
      return;
    }

    const startedAtMs = now.night.startedAtMs ?? null;
    if (live) {
      debounceStartMs = null; // any outage in progress is over, flap or real
      pauseAnchorMs = null;   // provably live: nothing before now is still owed
      liveSeenNightMs = startedAtMs ?? 0; // armed for THIS night (module header)
      offAirLogged = false;
      if (pausedByLiveness()) {
        timer.control('play');
        console.log('[night-liveness] liveness restored — resuming (it was liveness that paused)');
      }
      return;
    }

    // Not live — but is it an OUTAGE? Only if the stream has been live
    // during THIS night (module header: "Arming"). A never-live night is left
    // exactly alone, and everything scoped to an outage is cleared, because
    // there isn't one: a pause flag or anchor floor inherited from an earlier
    // night's real outage describes a debt this night does not owe.
    //
    // Clause 2 reads the DB anchor with the viewer poller's own granularity
    // (one snapshot a minute): a night opened on air whose stream drops in its
    // first seconds has a newest snapshot up to ~60s OLDER than the night, and
    // without the allowance the watchdog could never arm for that whole
    // outage. 90s covers it; a day-old anchor stays a day out.
    //
    // A night with NO start instant is DISARMED. Only a hand-edited row
    // produces one, and arming there would refund against yesterday's anchor
    // and hand back the whole run.
    const armed =
      (liveSeenNightMs != null && liveSeenNightMs === (startedAtMs ?? 0)) ||
      (startedAtMs != null && lastLiveMs != null && lastLiveMs >= startedAtMs - SNAPSHOT_GRANULARITY_MS);
    if (!armed) {
      // Outage-scoped state only. The pause owner is NOT touched here: an
      // un-armed night is a night with nothing to refund, not a night this
      // module stopped owning — and the live branch above is the only thing
      // that releases a pause it holds. Dropping it here would leave a
      // liveness-paused night frozen for the rest of the stream when the DB
      // anchor goes null for one tick, or reads older than the night (a night
      // whose start instant was rewritten).
      debounceStartMs = null;
      pauseAnchorMs = null;
      if (!offAirLogged) {
        offAirLogged = true;
        console.log('[night-liveness] not live, and the stream has not been live during this night — nothing to pause (arms on the first live read)');
      }
      return;
    }

    // Not live. If liveness already paused this night, there is nothing left
    // to do but keep waiting for `live` to come back true, above. Reading
    // `now.running` (not `before.running`) is what makes this the same guard
    // that protects a hand-paused timer above, but re-checked post-await —
    // a hand pause landing during THIS getLive() call reads as `!now.running`
    // here even though `before.running` was true when the tick started.
    if (!now.running) {
      if (!pausedByLiveness()) debounceStartMs = null;
      return;
    }

    if (debounceStartMs == null) {
      debounceStartMs = nowFn();
      console.log('[night-liveness] liveness lost — starting the debounce');
      return;
    }
    if (nowFn() - debounceStartMs >= debounceMs) {
      // Sustained: correct the clock back to the last provably-live instant,
      // not to now — see timer.js's pauseRetroactive() for the accumulator
      // math. Falls back to when the debounce itself started if the liveness
      // source has no better anchor (a cold session with no snapshot yet).
      // `now.running` was just re-confirmed above (no further await between
      // there and here), so this is not acting on stale state.
      //
      // …and never reaches back past our OWN last pause (see
      // `pauseAnchorMs`): that stretch is settled, and re-anchoring on a
      // `lastLiveMs` frozen at the start of a still-running outage would refund
      // it a second time.
      // pauseRetroactive records the owner ('liveness') with the timer.
      timer.pauseRetroactive(Math.max(lastLiveMs ?? debounceStartMs, pauseAnchorMs || 0));
      pauseAnchorMs = nowFn();
      debounceStartMs = null;
      console.log('[night-liveness] sustained outage — paused retroactively');
    }
  }

  function start(ms = intervalMs) {
    if (handle) return handle; // idempotent — a second start() must not leak a second interval
    handle = setInterval(() => {
      tick().catch((e) => console.warn('[night-liveness] tick failed:', e.message));
    }, ms);
    if (handle.unref) handle.unref();
    return handle;
  }
  function stop() {
    if (handle) { clearInterval(handle); handle = null; }
  }

  return {
    start, stop, settleDowntime,
    __test: { tick },
  };
}

module.exports = { createNightLiveness, proofReader };
