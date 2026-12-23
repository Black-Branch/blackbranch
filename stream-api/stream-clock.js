// The stream clock's sweep and signal (v201): every past-stream time is a moment on the wall clock
// (config/stream-clock.mjs holds the figures and the lookups; this module fills the rows they read).
// It runs on every install, whatever modules are on: started from the composition root (index.js).
//
// THE SIGNAL (stream.sessions.signal_*): when the stream signal started and ended.
//   • From the encoder: obs.js reports the output's start and stop (and, on connect, a start already
//     running). A start stamps the open session; one that comes before the session row exists counts
//     for that session when the row opens at most 30 minutes later (sessionStarted). A restart within
//     the same session keeps the first start. A stop stamps the end of the newest encoder-stamped
//     session not yet ended. signal_from = 'encoder'.
//   • Without one: once a session has ended, its recordings' earliest first frame and latest last
//     frame (a reported end only where a length is unknown), signal_from = 'platform' (the sweep;
//     never over an encoder's stamp).
//
// THE SWEEP (every 30 minutes while no stream is live, once when one ends):
//   • YouTube: every stream.sessions.yt_video_id is a piece; the pieces YouTube has not fully
//     described yet (no reported start, end or length) are asked of videos.list, 50 ids a call
//     (part=liveStreamingDetails,contentDetails: 1 unit a call): actualStartTime/actualEndTime are the
//     reported start and end, contentDetails.duration the length. Needs youtube.apiKey.
//   • Twitch: the channel's past broadcasts (helix/videos?type=archive, the app token of
//     twitch-app.js): each is a piece on the session it overlaps most (streamFor), created_at the
//     reported start, duration the length; Twitch reports no end. Needs the Twitch app keys and the
//     channel.
//   • every piece's `unsure` is written from the shared check (STREAM_CLOCK.unsure), so a new figure
//     re-checks them all: held against its own reported end, and vouched for by the stream's end as
//     told by something other than it (the encoder's stop, else another platform's recording; never
//     the platform signal, which this piece helped make); then the platform signal of the ended sessions
//     without an encoder's;
//   • then what was handed to onSwept: the after-stream subtitles' retiming (recording-subtitles.js),
//     while the captions module runs.
// Upserts on (platform, recording_id): running it twice writes nothing new. Its first run after v201
// is the back-fill of every stored stream its platforms still describe.
'use strict';

const { STREAM_CLOCK } = require('./streamClock.generated.js');

const SWEEP_MS = 30 * 60_000;
const TIMEOUT_MS = 15_000;
/** An encoder start this long before the session row opens still counts for it. */
const EARLY_START_MS = 30 * 60_000;
const YOUTUBE_IDS_PER_CALL = 50;
const TWITCH_PAGES = 10;

/** "PT7H3M12S" / "P1DT2H" → seconds; null when it is not a duration. */
function isoDuration(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(String(s || ''));
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

/** Twitch's "3h2m1s" → seconds; null when it is not a duration. */
function twitchDuration(s) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(String(s || ''));
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

const ms = (v) => {
  if (v === null || v === undefined) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** A stored piece row → the shared clock's recording (`first_frame_at`: the first frame as measured
 *  by its sound, v211; null = not measured). */
const recordingOf = (row) => ({
  platform: row.platform,
  reportedStart: ms(row.reported_start_at),
  reportedEnd: ms(row.reported_end_at),
  length: row.length_s === null || row.length_s === undefined ? null : Number(row.length_s),
  firstFrame: ms(row.first_frame_at),
});

/** Every piece with a reported start, beside its stream's encoder end: what independentEnd reads. */
const JUDGED_SQL = `SELECT p.id, p.stream_id, p.platform, p.recording_id, p.reported_start_at, p.reported_end_at, p.length_s, p.unsure, p.first_frame_at,
         CASE WHEN s.signal_from = 'encoder' THEN s.signal_ended_at END AS encoder_ended_at
    FROM stream.recording_pieces p LEFT JOIN stream.sessions s USING (stream_id)
   WHERE p.reported_start_at IS NOT NULL`;

/**
 * The end of `piece`'s stream as told by something other than the piece (ms epoch), or null: the
 * encoder's stop when the encoder stamped the stream, else the latest last frame of the stream's
 * recordings on OTHER platforms (`rows`: JUDGED_SQL's rows, any streams). Never the platform signal:
 * that is worked out from the recordings, this one among them, so it would vouch for itself.
 */
function independentEnd(piece, rows) {
  const encoder = ms(piece.encoder_ended_at);
  if (encoder !== null) return encoder;
  let end = null;
  for (const other of rows) {
    if (other.stream_id !== piece.stream_id || other.platform === piece.platform) continue;
    const rec = recordingOf(other);
    const first = STREAM_CLOCK.firstFrame(rec);
    if (first !== null && Number.isFinite(rec.length)) end = Math.max(end ?? -Infinity, first + rec.length * 1000);
  }
  return end;
}

/** The stream.sessions row whose span overlaps [from, to) most; null when none does. */
async function streamFor(pool, from, to) {
  const r = await pool.query(
    `SELECT stream_id FROM stream.sessions
      WHERE started_at < $2 AND COALESCE(ended_at, now()) > $1
      ORDER BY LEAST(COALESCE(ended_at, now()), $2) - GREATEST(started_at, $1) DESC, started_at
      LIMIT 1`, [from, to]);
  return r.rows[0]?.stream_id ?? null;
}

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {{ get(key: string): unknown }} [o.config]  the settings layer (instance-config.js)
 * @param {typeof fetch} [o.fetch]
 * @param {() => Promise<string|null>} [o.twitchToken]  twitch-app.js getAppToken
 */
function createStreamClock({
  pool, config = null, fetch: doFetch = globalThis.fetch, log = console, sweepMs = SWEEP_MS,
  twitchToken = () => require('./twitch-app').getAppToken(),
  youtubeBase = 'https://www.googleapis.com/youtube/v3', twitchBase = 'https://api.twitch.tv/helix',
} = {}) {
  const cfg = () => config || require('./instance-config').instanceConfig;
  const setting = (key) => { try { return String(cfg().get(key) ?? '').trim(); } catch { return ''; } };

  let running = false;
  let stopping = false;
  let timer = null;
  let first = null;    // the first tick, on a zero-delay timer
  let ticking = null;  // a tick in flight
  let sweeping = null;
  /** The encoder's output start while it runs (ms), else null: a session row opening later takes it. */
  let encoderStart = null;
  /** Called after each sweep (onSwept). */
  const afterSweep = [];
  const pendingWrites = new Set();
  const track = (p) => { pendingWrites.add(p); return p.finally(() => pendingWrites.delete(p)); };

  async function getJson(url, headers = {}) {
    const res = await doFetch(url, { headers: { accept: 'application/json', ...headers }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: res.status, body };
  }

  // ── the signal ──
  /** The encoder's output started at `at` (ms). Never throws. */
  function encoderStarted(at) {
    encoderStart = at;
    return track(pool.query(
      `UPDATE stream.sessions
          SET signal_started_at = CASE WHEN signal_from = 'encoder' AND signal_started_at IS NOT NULL
                                       THEN LEAST(signal_started_at, $1) ELSE $1 END,
              signal_ended_at = NULL, signal_from = 'encoder'
        WHERE ended_at IS NULL`, [new Date(at)])
      .then(() => {}, (e) => log.warn(`[clock] encoder start not stamped: ${e.message}`)));
  }

  /** The encoder's output stopped at `at` (ms). Never throws. */
  function encoderStopped(at) {
    encoderStart = null;
    // Only a stream still open, or one that ended within 10 minutes of the stop: a stop missed once
    // (OBS closed while disconnected) is never stamped days later by the next one.
    return track(pool.query(
      `UPDATE stream.sessions SET signal_ended_at = $1
        WHERE stream_id = (SELECT stream_id FROM stream.sessions
                            WHERE signal_from = 'encoder' AND signal_ended_at IS NULL AND signal_started_at <= $1
                              AND (ended_at IS NULL OR ended_at >= $1::timestamptz - interval '10 minutes')
                            ORDER BY signal_started_at DESC LIMIT 1)`, [new Date(at)])
      .then(() => {}, (e) => log.warn(`[clock] encoder stop not stamped: ${e.message}`)));
  }

  /** lifecycle's onStreamStart: a running encoder's start counts for the new session when it came at
   *  most 30 minutes before the row. Never throws. */
  function sessionStarted(streamId) {
    if (encoderStart === null || !streamId) return Promise.resolve();
    return track(pool.query(
      `UPDATE stream.sessions SET signal_started_at = $2, signal_ended_at = NULL, signal_from = 'encoder'
        WHERE stream_id = $1 AND $2 >= started_at - make_interval(secs => $3)
          AND signal_from IS DISTINCT FROM 'encoder'`, [String(streamId), new Date(encoderStart), EARLY_START_MS / 1000])
      .then(() => {}, (e) => log.warn(`[clock] encoder start not stamped on the new stream: ${e.message}`)));
  }

  // ── the sweep ──
  async function sweepYouTube() {
    // Until YouTube is asked (or with no key to ask it), a YouTube piece starts at the stream's signal
    // start, else its row's: not YouTube's word, so it is marked unsure.
    await pool.query(
      `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, unsure)
       SELECT stream_id, 'youtube', yt_video_id, COALESCE(signal_started_at, started_at), true FROM stream.sessions
        WHERE yt_video_id IS NOT NULL AND yt_video_id <> ''
       ON CONFLICT (platform, recording_id) DO NOTHING`);
    const key = setting('youtube.apiKey');
    if (!key) return 0;
    const asked = (await pool.query(
      `SELECT recording_id, stream_id FROM stream.recording_pieces
        WHERE platform = 'youtube' AND (reported_start_at IS NULL OR reported_end_at IS NULL OR length_s IS NULL)
        ORDER BY id`)).rows;
    if (!asked.length) return 0;
    const ids = asked.map((r) => r.recording_id);
    const streamOf = new Map(asked.map((r) => [r.recording_id, r.stream_id]));
    // What the stream's other recordings and its encoder say of its end (independentEnd).
    const judged = (await pool.query(JUDGED_SQL)).rows;
    let written = 0;
    for (let i = 0; i < ids.length && !stopping; i += YOUTUBE_IDS_PER_CALL) {
      const batch = ids.slice(i, i + YOUTUBE_IDS_PER_CALL);
      const r = await getJson(`${youtubeBase}/videos?part=liveStreamingDetails,contentDetails&id=${batch.map(encodeURIComponent).join(',')}&key=${encodeURIComponent(key)}`);
      if (r.status !== 200) throw new Error(`YouTube's video list answered ${r.status}`);
      for (const v of Array.isArray(r.body?.items) ? r.body.items : []) {
        const start = ms(v?.liveStreamingDetails?.actualStartTime);
        if (!v?.id || start === null) continue;
        const end = ms(v.liveStreamingDetails.actualEndTime);
        const told = isoDuration(v.contentDetails?.duration);
        const length = told && told > 0 ? told : null;
        // YouTube's own word: its start replaces the stand-in, and the check is made afresh.
        const streamId = streamOf.get(v.id);
        const encoder = judged.find((r) => r.stream_id === streamId)?.encoder_ended_at ?? null;
        const unsure = STREAM_CLOCK.unsure({ platform: 'youtube', reportedStart: start, reportedEnd: end, length },
          independentEnd({ platform: 'youtube', stream_id: streamId, encoder_ended_at: encoder }, judged));
        const u = await pool.query(
          `UPDATE stream.recording_pieces SET reported_start_at = $2, reported_end_at = $3, length_s = COALESCE($4, length_s), unsure = $5, checked_at = now()
            WHERE platform = 'youtube' AND recording_id = $1
              AND (reported_start_at IS DISTINCT FROM $2 OR reported_end_at IS DISTINCT FROM $3
                   OR length_s IS DISTINCT FROM COALESCE($4, length_s) OR unsure IS DISTINCT FROM $5)`,
          [v.id, new Date(start), end === null ? null : new Date(end), length, unsure]);
        written += u.rowCount;
      }
    }
    return written;
  }

  async function twitchUserId(headers) {
    const id = setting('platform.twitch.broadcasterId');
    if (id) return id;
    const login = setting('platform.twitch.channel').toLowerCase();
    if (!login) return null;
    const r = await getJson(`${twitchBase}/users?login=${encodeURIComponent(login)}`, headers);
    if (r.status !== 200) throw new Error(`Twitch's user lookup answered ${r.status}`);
    return r.body?.data?.[0]?.id ?? null;
  }

  async function sweepTwitch() {
    const clientId = setting('twitch.clientId');
    if (!clientId || (!setting('platform.twitch.broadcasterId') && !setting('platform.twitch.channel'))) return 0;
    const token = await twitchToken();
    if (!token) return 0;
    const headers = { 'client-id': clientId, authorization: `Bearer ${token}` };
    const userId = await twitchUserId(headers);
    if (!userId) return 0;
    let written = 0;
    let cursor = '';
    // Every id the archive list named; `whole` once the list ran out.
    const listed = [];
    let whole = false;
    for (let page = 0; page < TWITCH_PAGES && !stopping; page++) {
      const r = await getJson(`${twitchBase}/videos?user_id=${encodeURIComponent(userId)}&type=archive&first=100${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`, headers);
      if (r.status === 401) require('./twitch-app').invalidateAppToken?.();
      if (r.status !== 200) throw new Error(`Twitch's video list answered ${r.status}`);
      for (const v of Array.isArray(r.body?.data) ? r.body.data : []) {
        if (v?.id) listed.push(String(v.id));
        const start = ms(v?.created_at);
        const length = twitchDuration(v?.duration);
        if (!v?.id || start === null || !length) continue;
        const streamId = await streamFor(pool, new Date(start), new Date(start + length * 1000));
        if (!streamId) continue;
        const u = await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present, checked_at)
           VALUES ($1, 'twitch', $2, $3, $4, true, now())
           ON CONFLICT (platform, recording_id) DO UPDATE SET stream_id = EXCLUDED.stream_id,
             reported_start_at = EXCLUDED.reported_start_at, length_s = EXCLUDED.length_s, present = true, checked_at = now()
           WHERE recording_pieces.stream_id IS DISTINCT FROM EXCLUDED.stream_id
              OR recording_pieces.reported_start_at IS DISTINCT FROM EXCLUDED.reported_start_at
              OR recording_pieces.length_s IS DISTINCT FROM EXCLUDED.length_s
              OR NOT recording_pieces.present`,
          [streamId, String(v.id), new Date(start), length]);
        written += u.rowCount;
      }
      cursor = r.body?.pagination?.cursor || '';
      if (!cursor) { whole = true; break; }
    }
    // Twitch deletes past broadcasts after its keep period, oldest first, so an expired one is older
    // than everything the list still names. Read to its end, the list names every archive Twitch
    // keeps: a piece it does not name is gone, whatever its date. A list cut short (the page limit,
    // a stop) or empty says nothing about what it left out; a piece listed again is present again.
    if (whole && listed.length) {
      const u = await pool.query(
        `UPDATE stream.recording_pieces SET present = false, checked_at = now()
          WHERE platform = 'twitch' AND present AND NOT (recording_id = ANY($1))`,
        [listed]);
      written += u.rowCount;
    }
    return written;
  }

  /** The `unsure` of every piece the shared check can judge (a reported start and end), each beside
   *  the end something else tells of its stream (independentEnd), which can vouch for it; so a new
   *  figure or a new recording re-checks them all. A piece with no reported end keeps the mark it was
   *  written with (a YouTube stand-in stays unsure; a Twitch piece is never condemned by another
   *  platform's end). Returns how many changed. */
  async function markUnsure() {
    const rows = (await pool.query(JUDGED_SQL)).rows;
    let changed = 0;
    for (const row of rows) {
      if (row.reported_end_at === null) continue;
      const u = STREAM_CLOCK.unsure(recordingOf(row), independentEnd(row, rows));
      if (u === row.unsure) continue;
      await pool.query('UPDATE stream.recording_pieces SET unsure = $2 WHERE id = $1', [row.id, u]);
      changed += 1;
    }
    return changed;
  }

  /** The ended sessions with no encoder stamp: from their recordings' earliest first frame to their
   *  latest last frame (the shared clock's, each platform's figure counted). A recording of unknown
   *  length ends at its reported end. Not the latest reported end: YouTube reports its end some time
   *  after the recording's last frame, and that stretch would read as a gap in every recording. */
  async function platformSignal() {
    const rows = (await pool.query(
      `SELECT r.stream_id, r.platform, r.reported_start_at, r.reported_end_at, r.length_s, r.first_frame_at,
              s.signal_started_at, s.signal_ended_at, s.signal_from
         FROM stream.recording_pieces r JOIN stream.sessions s USING (stream_id)
        WHERE r.reported_start_at IS NOT NULL AND s.ended_at IS NOT NULL
          AND s.signal_from IS DISTINCT FROM 'encoder'`)).rows;
    const spans = new Map();
    for (const row of rows) {
      const rec = recordingOf(row);
      const first = STREAM_CLOCK.firstFrame(rec);
      const last = Number.isFinite(rec.length) ? first + rec.length * 1000 : rec.reportedEnd;
      const s = spans.get(row.stream_id) ?? { row, first: Infinity, last: null };
      s.first = Math.min(s.first, first);
      if (Number.isFinite(last)) s.last = Math.max(s.last ?? -Infinity, last);
      spans.set(row.stream_id, s);
    }
    let changed = 0;
    for (const [streamId, { row, first, last }] of spans) {
      if (row.signal_from === 'platform' && ms(row.signal_started_at) === first && ms(row.signal_ended_at) === last) continue;
      await pool.query(
        `UPDATE stream.sessions SET signal_started_at = $2, signal_ended_at = $3, signal_from = 'platform'
          WHERE stream_id = $1 AND signal_from IS DISTINCT FROM 'encoder'`,
        [streamId, new Date(first), last === null ? null : new Date(last)]);
      changed += 1;
    }
    return changed;
  }

  /** One sweep; a second call while one runs joins it. A platform that fails is logged and the rest
   *  still runs. */
  function sweep() {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      const out = { youtube: 0, twitch: 0, unsure: 0, signals: 0 };
      try { out.youtube = await sweepYouTube(); } catch (e) { log.warn(`[clock] YouTube: ${e.message}`); }
      if (!stopping) { try { out.twitch = await sweepTwitch(); } catch (e) { log.warn(`[clock] Twitch: ${e.message}`); } }
      if (stopping) return out;
      out.unsure = await markUnsure();
      out.signals = await platformSignal();
      // What reads the recordings' times (the after-stream subtitles' retiming), once they are
      // written; inside the sweep, so stop() waits for it too.
      for (const fn of afterSweep) {
        if (stopping) break;
        try { await fn({ stopping: () => stopping }); } catch (e) { log.warn(`[clock] after the sweep: ${e.message}`); }
      }
      return out;
    })();
    return sweeping.finally(() => { sweeping = null; });
  }

  // A tick in flight (its live check runs before sweep() is called) is waited for by stop(), and none
  // starts once stopping: the caller ends the pool after stop() resolves.
  function tick() {
    if (stopping || ticking) return ticking;
    ticking = tickOnce().finally(() => { ticking = null; });
    return ticking;
  }
  async function tickOnce() {
    try {
      if ((await pool.query('SELECT 1 FROM stream.sessions WHERE ended_at IS NULL LIMIT 1')).rowCount > 0) return;
      if (stopping) return;
      const r = await sweep();
      if (r.youtube || r.twitch || r.unsure || r.signals) {
        log.log(`[clock] sweep: ${r.youtube} YouTube and ${r.twitch} Twitch recordings timed, ${r.unsure} unsure marks changed, ${r.signals} stream signals from the platforms`);
      }
    } catch (e) { log.warn(`[clock] sweep failed: ${e.message}`); }
  }

  function start() {
    if (running) return;
    running = true;
    stopping = false;
    timer = setInterval(tick, sweepMs);
    timer.unref?.();
    first = setTimeout(tick, 0);
    first.unref?.();
  }

  /** Stop the timer and any sweep at its next request; resolves once what is in flight has written. */
  function stop() {
    running = false;
    stopping = true;
    if (timer) clearInterval(timer);
    clearTimeout(first);
    timer = null;
    return Promise.allSettled([ticking, sweeping, ...pendingWrites].filter(Boolean)).then(() => {});
  }

  /** lifecycle's onStreamEnd: one sweep. Never throws. */
  function streamEnded() {
    if (!running) return;
    sweep().catch((e) => log.warn(`[clock] sweep at stream end failed: ${e.message}`));
  }

  /** `fn({ stopping })` runs after each sweep; `stopping()` turns true when the clock stops. */
  function onSwept(fn) { afterSweep.push(fn); }

  return { encoderStarted, encoderStopped, sessionStarted, sweep, start, stop, streamEnded, onSwept };
}

module.exports = { createStreamClock, streamFor, recordingOf, independentEnd, isoDuration, twitchDuration };
