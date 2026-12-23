// ── A platform that dropped while the stream goes on ────────────────────────
// Fed every poller report platform-states.js accepts. While a stream is open, it remembers each
// platform seen `live` in that stream; when such a platform has not read `live` for OFFLINE_PUSH_MS
// while another platform reads `live` in the same report, it pushes once (notify.js, quiet tier).
// Once per platform per stream, keyed by the stream id.
//
// The clock starts at the first report after the platform's last `live` that does not read `live`;
// `offline`, `unknown` and `upcoming` all count toward it and only a `live` report ends the
// stretch. `unknown` counts because a platform that is really down can read exactly like the
// site's own blindness: on 2026-12-20 stream.place switched between `offline` and `unknown` every
// one to five minutes for 3 h 40 min. A silence (no report for longer than platform-states
// believes one) clears every stretch: nothing is concluded from no reports, and after one the
// clock starts at the next report. At a stream's end every
// platform goes down within minutes of the others (the last trailed by up to ~7 min on
// 2026-10-23), so the "another platform still live" condition and the 10 minutes keep the end from
// pushing.
//
// In memory: a restart (or a heartbeat gap that loses the stream's id) forgets which platforms were
// live and which were pushed, so it can miss a push, and a platform that comes back and drops again
// after one can be pushed a second time. It never invents one.

'use strict';

const OFFLINE_PUSH_MS = 10 * 60_000;
const NAMES = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube', streamplace: 'stream.place' };

/**
 * @param {object} deps
 * @param {(key: string, title: string, message: string) => unknown} deps.notify
 * @param {() => string | null} deps.openStreamId the open stream's id, or null when none is open
 */
function createPlatformOffline({ notify, openStreamId }) {
  let streamId = null;
  let liveSeen = new Set();
  let pushed = new Set();
  let notLiveSince = new Map(); // platform → its first not-`live` report since its last `live` or a silence

  /**
   * One report's public platforms ({ name: { state } }), when it arrived, and whether a silence
   * came before it.
   */
  function observe(platforms, at, afterSilence) {
    const id = openStreamId();
    if (id !== streamId) { streamId = id; liveSeen = new Set(); pushed = new Set(); notLiveSince = new Map(); }
    if (!id) return;
    if (afterSilence) notLiveSince.clear();
    for (const [name, p] of Object.entries(platforms)) {
      if (p.state === 'live') { liveSeen.add(name); notLiveSince.delete(name); }
      else if (!notLiveSince.has(name)) notLiveSince.set(name, at);
    }
    for (const [name, since] of notLiveSince) {
      if (!liveSeen.has(name) || pushed.has(name) || at - since < OFFLINE_PUSH_MS) continue;
      const otherLive = Object.entries(platforms).some(([n, p]) => n !== name && p.state === 'live');
      if (!otherLive) continue;
      pushed.add(name);
      notify(`platform-offline.${id}.${name}`, 'A platform went offline',
        `${NAMES[name] || name} has not read live for 10 minutes while the stream goes on elsewhere.`);
    }
  }

  return { observe };
}

module.exports = { createPlatformOffline };
