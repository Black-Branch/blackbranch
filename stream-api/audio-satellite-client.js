'use strict';
// Client half of the audio satellite (see audio-satellite.js). When instance key
// audio.satelliteUrl (env AUDIO_SATELLITE_URL) is set, tts.js and sounds.js ship audio bytes to the rig
// instead of spawning pw-play locally; unset (the default) leaves the local
// spawn path untouched. play() mirrors the {done, kill} contract of tts.js's local
// playFile: `done` resolves at sink drain (the satellite ends the long-poll
// body only when pw-play exits) and NEVER rejects — audio is best-effort, like
// OBS. It resolves `true` only when the satellite confirmed the clip played to its end, or until our
// kill (the caller's time limit) cut it, else `false` with one journal line (never the address): tts.js and sounds.js refund a paid clip on `false`.
// Known limit: a clip that played and whose answer was lost on the way looks like one that never played; it is refunded.
// The cost: a player that hangs on the PC until the limit is charged, since it looks the same as a long clip.

const fs = require('fs');
const { instanceConfig } = require('./instance-config');

// After a kill, how long the satellite has to end its answer before the request is given up.
const KILL_GRACE_MS = 5000;

const address = () => (instanceConfig.get('audio.satelliteUrl') || '').replace(/\/$/, '');

function enabled() {
  return !!address();
}

/** An error's code or kind. Never its message: an unusable address is quoted in it. */
function errorName(e) {
  return (e.cause && e.cause.code) || (typeof e.code === 'string' && e.code) || e.name;
}

/** Whether a 2xx body (heartbeat spaces, then one JSON object) says the clip played to its end, or,
 *  when we cut it (`cut`: our kill came after it had started), that it was playing until then. */
function playedToEnd(text, cut) {
  try {
    const answer = JSON.parse(text);
    return answer.killed === true ? cut : answer.done === true;
  } catch {
    return false;
  }
}

/** @param {string} file
 *  @param {{ sink?: string, graceMs?: number }} [o]  graceMs: tests only */
function play(file, { sink, graceMs = KILL_GRACE_MS } = {}) {
  const base = address(); // once per play: its kill goes where its bytes went
  const request = new AbortController();
  let playId = null;
  let killed = false;
  let cut = false; // killed after the satellite had started it (its id was here)
  let ended = false;
  let grace = null;
  const sendKill = () => {
    fetch(`${base}/play/${playId}`, { method: 'DELETE' }).catch((e) =>
      console.warn('[satellite] kill failed:', errorName(e))
    );
  };
  /** Resolves with why the clip is not known to have played to its end or our limit, or null when it is. */
  const send = async () => {
    const body = fs.readFileSync(file);
    const res = await fetch(`${base}/play${sink ? `?sink=${encodeURIComponent(sink)}` : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
      signal: request.signal,
    });
    if (!res.ok) {
      request.abort(); // its body is not read
      return `HTTP ${res.status}`;
    }
    // The id is flushed in the headers before playback ends, so a kill can
    // land mid-play; fetch resolves on headers, res.text() is the long-poll.
    playId = res.headers.get('x-play-id');
    if (killed && playId) sendKill(); // kill() fired while the POST was in flight
    // Completes only when the sink has drained (or the play was killed).
    const answer = await res.text();
    return playedToEnd(answer, cut) ? null : 'the satellite did not confirm it';
  };
  const done = send()
    .catch((e) => (request.signal.aborted ? 'stopped, and the satellite never ended its answer' : errorName(e)))
    .then((why) => {
      ended = true;
      clearTimeout(grace);
      if (why) console.warn(`[satellite] not played to its end: ${why}`);
      return !why;
    });
  return {
    done,
    kill: () => {
      if (killed || ended) return;
      killed = true;
      cut = !!playId;
      if (playId) sendKill();
      // A satellite that went silent must not hold the queue: `done` always ends.
      grace = setTimeout(() => request.abort(), graceMs);
      grace.unref();
    },
  };
}

module.exports = { enabled, play };
