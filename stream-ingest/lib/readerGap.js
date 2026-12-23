// A chat reader's stretch without its subscribed socket, as a recorded fact (migration v206). Every
// platform reader (platforms/*.js, home connection only) calls `down(why)` when its socket is gone
// and `up()` when it is subscribed again:
//   • the first moment a stretch is seen while a stream is live, one unexplained result on the path
//     reader/<platform> (stream-api deliveries.js alarms it after 3 minutes while live);
//   • `up()` records a success (the path works again) and, for a stretch that touched a live stream,
//     the stretch itself — from, to, why — which stream-api keeps in stream.reader_gaps.
// A stretch that starts offline is looked at again every 30 seconds, so a stream going live while
// the reader is down still counts. `why` is our words (a close code, a refused setup call), never a
// person's. Best effort: a lost record is one log line (lib/api.js recordDelivery).

import { recordDelivery } from './api.js';
import { getStreamId } from './session.js';

const RECHECK_MS = 30_000;

/**
 * @param {string} platform  e.g. 'kick'
 * @param {object} [deps]
 * @returns {{ down: (why: string) => void, up: () => ({ from: number, to: number } | null), stop: () => void }}
 *   `up()` answers the stretch it ended when that stretch touched a live stream, else null.
 */
export function createReaderGap(platform, {
  record = recordDelivery, isLive = () => getStreamId() != null, now = Date.now,
  every = setInterval, cancel = clearInterval,
} = {}) {
  const path = `reader/${platform}`;
  let since = null;   // when the current stretch began (ms), or null while subscribed
  let why = '';
  let seenLive = false;
  let timer = null;
  let stopped = false;

  const look = () => {
    if (since == null || seenLive || !isLive()) return;
    seenLive = true;
    record(path, 'unexplained', { code: 'no-socket', error: why.slice(0, 120) });
    if (timer) { cancel(timer); timer = null; }
  };

  return {
    down(reason) {
      if (stopped || since != null) return; // one stretch, however many reconnect tries it takes
      since = now();
      why = String(reason || 'socket closed');
      look();
      if (!seenLive) { timer = every(look, RECHECK_MS); timer?.unref?.(); }
    },
    up() {
      if (stopped) return null;
      const from = since;
      const touched = from != null && (seenLive || isLive());
      if (timer) { cancel(timer); timer = null; }
      since = null;
      seenLive = false;
      const to = now();
      record(path, 'ok', touched
        ? { gap: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), why: why.slice(0, 120) } }
        : {});
      return touched ? { from, to } : null;
    },
    // The reader is switched off (or the process ends). A stretch it recorded as a failure while live
    // would otherwise keep reader/<platform> failing for good, and push "Chat reader down" at the
    // next stream (2026-12-16): it is retired instead — no longer failing, no push either way. A
    // restarted reader records its own outcome from scratch. Nothing is recorded after stop (a
    // socket's own close event can land after it).
    stop() {
      if (timer) { cancel(timer); timer = null; }
      if (since != null && seenLive) record(path, 'retired');
      since = null;
      seenLive = false;
      stopped = true;
    },
  };
}
