// Deliveries: every outward action's result, in one place (migration v204).
//
// Each outward send — a chat copy, a token refresh, a Stream info write, a caption upload, an
// AutoMod release, a moderation action, a webhook, a go-live post, a push — reports its outcome to
// stream.record_delivery(path, outcome, …), from whichever service made it: web and stream-ingest
// call the SQL function themselves, stream-api through `record` below. The function holds the alarm
// rules and leaves a pending alarm on the path's row; THIS module is the only one that pushes: once a
// minute it takes every pending alarm, clears it, and sends one push through notify.js (the path and
// a count, never an error text: an error is a platform's words and a push is a lock screen).
//
// Recording is best effort: a failed write is one log line and never touches the action.
'use strict';

const SWEEP_MS = 60_000;

// A chat reader (path reader/<platform>, migration v206) records one unexplained failure when a
// stretch without its socket starts while live, and a success when it is subscribed again. Its alarm
// is a time rule the function cannot hold: failing for 3 minutes while a stream is open. Set here,
// before the take, so the same sweep pushes it; the next success recovers it through the function.
const READER_ALARM_SQL = `
  UPDATE stream.delivery_paths
     SET alarmed_since = now(),
         pending_alarm = CASE WHEN pending_alarm = 'recover' THEN NULL ELSE 'fail' END
   WHERE path LIKE 'reader/%' AND alarmed_since IS NULL
     AND failing_since <= now() - interval '3 minutes'
     AND EXISTS (SELECT 1 FROM stream.sessions WHERE ended_at IS NULL)`;

// Takes the pending alarms and clears them in one statement, so two processes (a restart's overlap)
// never push the same alarm twice. `recent` is the unexplained failures of the last 30 minutes.
const TAKE_ALARMS_SQL = `
  UPDATE stream.delivery_paths d SET pending_alarm = NULL
    FROM (SELECT path, pending_alarm FROM stream.delivery_paths
           WHERE pending_alarm IS NOT NULL FOR UPDATE SKIP LOCKED) p
   WHERE d.path = p.path
  RETURNING d.path, p.pending_alarm AS alarm, d.fail_streak AS streak,
    floor(extract(epoch FROM now() - d.failing_since) / 60)::int AS minutes,
    (SELECT coalesce(sum(c.unexplained), 0)::int FROM stream.delivery_counts c
      WHERE c.path = d.path AND c.bucket >= now() - interval '30 minutes') AS recent`;

/** The push for one taken alarm: { key, title, message }. Path and counts only. */
function alarmPush({ path, alarm, streak, recent, minutes }) {
  const key = `delivery.${alarm}.${path.replace(/\//g, '.')}`;
  const reader = path.startsWith('reader/');
  if (alarm === 'recover') return reader
    ? { key, title: 'Chat reader back', message: `${path} is reading chat again.` }
    : { key, title: 'Delivery works again', message: `${path} delivered again.` };
  if (reader) return { key, title: 'Chat reader down', message: `${path}: no chat read for ${minutes ?? '?'} min while live. The Admin Panel's Doctor has the detail.` };
  const n = /^(chat-copy|push)\//.test(path) ? `${recent} unexplained failures in 30 minutes` : `${streak} unexplained failure${streak === 1 ? '' : 's'} in a row`;
  return { key, title: 'Delivery failing', message: `${path}: ${n}. The Admin Panel's Doctor has the detail.` };
}

function createDeliveries({ pool, notify, notifyEnabled = () => false, coolingDown = () => false, log = console, schedule = setInterval, cancel = clearInterval }) {
  /** Record one outcome. Never rejects. `d`: { code, error, ref, noRetry }. */
  function record(path, outcome, d = {}) {
    return pool.query('SELECT stream.record_delivery($1, $2, $3, $4, $5, $6)', [
      path, outcome, d.code ?? null, d.error ?? null, d.ref != null ? String(d.ref) : null, !!d.noRetry,
    ]).then(() => undefined, (e) => { log.warn(`[deliveries] record failed path=${path}: ${e.message}`); });
  }

  /** One reader stretch without its socket while live: a row in stream.reader_gaps (kept 90 days). Never rejects. */
  function recordGap(platform, fromMs, toMs, why) {
    return pool.query(
      `WITH ins AS (INSERT INTO stream.reader_gaps (platform, from_at, to_at, why) VALUES ($1, $2, $3, $4))
       DELETE FROM stream.reader_gaps WHERE to_at < now() - interval '90 days'`,
      [platform, new Date(fromMs), new Date(toMs), why ?? null],
    ).then(() => undefined, (e) => { log.warn(`[deliveries] reader gap failed platform=${platform}: ${e.message}`); });
  }

  /** A chat reader switched off (stream-ingest lib/readerGap.js stop): its path is no longer failing,
   *  and nothing is pushed either way — a pending alarm is dropped. Never rejects. */
  function retire(path) {
    return pool.query(
      `UPDATE stream.delivery_paths SET failing_since = NULL, fail_streak = 0, alarmed_since = NULL, pending_alarm = NULL
        WHERE path = $1 AND path LIKE 'reader/%'`, [path],
    ).then(() => undefined, (e) => { log.warn(`[deliveries] retire failed path=${path}: ${e.message}`); });
  }

  /** Take every pending alarm and push each once. Resolves to the number pushed. */
  async function sweep() {
    await pool.query(READER_ALARM_SQL);
    const { rows } = await pool.query(TAKE_ALARMS_SQL);
    for (const r of rows) {
      const p = alarmPush(r);
      // notify.js holds a second push for one key for 15 minutes. A path that fails, recovers and
      // fails again inside that would lose its second "failing": an alarm that was not sent goes
      // back on the row and is tried at the next sweep (a recovery meanwhile cancels it there).
      // A key still held is not asked at all: each ask counts as one more in the push's
      // "(+N more)", so a held alarm read as ten (2026-12-16).
      const held = notifyEnabled() && coolingDown(p.key);
      const sent = held ? false : await notify(p.key, p.title, p.message);
      // Put back only while the row still says the same: a "failing" while the path is alarmed, a
      // "works again" while it is not. In a restart's overlap the other process may have seen the
      // path recover meanwhile (2026-12-16).
      if (!sent && notifyEnabled()) {
        await pool.query(
          `UPDATE stream.delivery_paths SET pending_alarm = $2
            WHERE path = $1 AND pending_alarm IS NULL AND (alarmed_since IS NOT NULL) = ($2 = 'fail')`, [r.path, r.alarm]);
      }
    }
    return rows.length;
  }

  let handle = null;
  let running = null;
  let stopped = false;
  function run() {
    if (stopped || running) return running || Promise.resolve();
    running = sweep()
      .catch((e) => log.warn(`[deliveries] sweep failed: ${e.message}`))
      .finally(() => { running = null; });
    return running;
  }
  function start() {
    handle = schedule(run, SWEEP_MS);
    handle?.unref?.();
  }
  /** The drain's step before pool.end(): no new sweep; resolves when a running one is done. */
  function stop() {
    stopped = true;
    if (handle != null) { cancel(handle); handle = null; }
    return running || Promise.resolve();
  }

  /** POST /deliveries/record — stream-ingest's results (it has no database of its own). Internal only;
   *  answers 202 whatever the write does, like /ops/notify: the caller never branches on it. */
  function registerRoutes(app, { requireInternal, wrap }) {
    app.post('/deliveries/record', requireInternal, wrap(async (req, res) => {
      const b = req.body || {};
      if (typeof b.path !== 'string' || !PATH_RE.test(b.path)) return res.status(400).json({ error: 'bad_body' });
      // A chat reader switched off retires its path (readerGap.js stop); only a reader's.
      if (b.outcome === 'retired' && b.path.startsWith('reader/')) { retire(b.path); return res.status(202).json({ ok: true }); }
      if (!OUTCOMES.has(b.outcome)) return res.status(400).json({ error: 'bad_body' });
      const str = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);
      record(b.path, b.outcome, { code: str(b.code, 60), error: str(b.error, 120), ref: str(b.ref, 80), noRetry: b.noRetry === true });
      // A reader's success that ended a stretch while live carries the stretch (migration v206).
      const g = b.gap;
      if (g && b.outcome === 'ok' && b.path.startsWith('reader/')) {
        const from = Date.parse(g.from), to = Date.parse(g.to);
        if (Number.isFinite(from) && Number.isFinite(to) && to >= from) recordGap(b.path.slice(7), from, to, str(g.why, 120));
      }
      res.status(202).json({ ok: true });
    }));
  }

  return { record, sweep, start, stop, registerRoutes };
}

// The path's shape as the table's CHECK has it (migration v204).
const PATH_RE = /^[a-z][a-z0-9-]{0,30}\/[a-z0-9][a-z0-9._-]{0,47}$/;
const OUTCOMES = new Set(['ok', 'refused', 'unexplained']);

module.exports = { createDeliveries };
