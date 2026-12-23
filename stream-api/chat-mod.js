// ── Chat moderation fan-out ─────────────────────────────────────────────────
// Mod actions initiated site-side (Next.js owns the site.* writes) or mirrored
// FROM a platform (stream-ingest connectors): flag stream.chat_log rows, redact
// the WS catch-up buffer, and broadcast the delete/purge/settings frames every
// client keys off — plus the streamer's spotlight pick, a mod's announcement and the DM nudge. No money, no
// identity writes.

const { NATIVE_PLATFORM, NATIVE_SQL, isNativePlatform } = require('./native-platform');
const { STICKER_TOTAL } = require('./stickerTotal.generated');

/** The longest announcement — web's /api/mod/announce holds the same limit. */
const ANNOUNCE_MAX = 300;
// site.chat_settings.gif_mode's values (migrate-v199).
const GIF_MODES = new Set(['off', 'subscribers', 'everyone']);
// site.chat_settings.gif_rating's values and gif_gap_seconds' ceiling (web chatGifSettings.ts).
const GIF_RATINGS = new Set(['g', 'pg', 'pg-13', 'r']);
/** How long a highlight made by a message read aloud stays, when nothing replaces it. */
const SPOTLIGHT_AUTO_MS = 30_000;
const GIF_GAP_MAX = 3600;

// ── A ban, timeout or unban made ON a platform (task 112) ──────────────────────
// The kinds stream-ingest names (platforms/moderation.test.js has what each platform's chat sends):
// Twitch's CLEARCHAT 'ban' or 'timeout' (with its length, never who did it; Twitch's IRC sends no
// unban); Kick's UserBannedEvent 'ban' or 'timeout' and UserUnbannedEvent 'unban' (who did it); and
// YouTube's by-author clear 'removed' (YouTube does not say ban, timeout or hide, nor who).
// A ban, timeout or removal comes to POST /chat/platform-delete (which also removes their lines); an
// UNBAN comes to its own route, POST /chat/platform-unban, so a stream-api that does not know it (the
// code before task 112) answers 404 and can never take an unban for a ban and remove the lines.
const DELETE_KINDS = new Set(['ban', 'timeout', 'removed']);
const EVENT_PLATFORMS = new Set(['twitch', 'kick', 'youtube']);

/** The longest timeout each platform allows, in seconds (Twitch 2 weeks, Kick 10,080 minutes); a
 *  longer length from the ingest is capped to it, and anything else to a 32-bit integer. */
const MAX_TIMEOUT_SECONDS = { twitch: 1_209_600, kick: 604_800 };
const INT32_MAX = 2_147_483_647;

/** The site's own actions whose echo a platform's event can be: a site ban comes back as a ban; a
 *  site timeout, or the purge's 1-second Twitch timeout, as a timeout; YouTube's by-author clear
 *  after any of them. Within ECHO_WINDOW of the event (before it, or during the settle) — and only
 *  while it still stood when the event arrived: a site ban already lifted by a site unban is not
 *  the echo of a ban made on the platform now (UNDONE_BY). */
const ECHO_OF = { ban: ['ban'], timeout: ['timeout', 'purge'], unban: ['unban'], removed: ['ban', 'timeout', 'purge'] };
const UNDONE_BY = { ban: ['unban'], timeout: ['unban'], unban: ['ban', 'timeout'], removed: ['unban'] };
const ECHO_WINDOW = "interval '2 minutes'";

/** How long the record of a platform's event waits before it is matched: the site's own call to
 *  that platform writes its row only once the platform has answered (8 s per call, a second call as
 *  the broadcaster after a 403), and the platform's event can arrive before that answer. */
const PLATFORM_EVENT_SETTLE_MS = 20_000;

// One statement: is this the echo of the site's own action (its platform row by the platform account,
// or its mod-log row on the person, written before the fan-out starts; in both, not undone by an
// opposite site action before the event happened), or the same event told twice? If not, the record
// (site.mod_log, action platform_<kind>, by 'platform:<platform>') and the event row that points at
// it. ONE clock: the arrival is the database's now() less the wait stream-api measured on its own
// monotonic clock, so every time compared here is the database's (never stream-api's wall clock).
// "Before the event happened" is the platform's own time when it sends one (no later than the
// arrival), so a site ban lifted seconds before its own echo arrived is still recognized. Known limit:
// when the platform's clock runs behind, or an old event is replayed, a site ban, a site unban and a
// real ban on the platform all inside the two minutes can be read as the site's own echo (unrecorded).
// Who did it is kept once, on the event row (Mod history reads it there; "Delete my account" clears
// it there). $1 platform · $2 platform user id · $3 canonical · $4 kind · $5 username · $6 seconds ·
// $7 by id · $8 by name · $9 platform time · $10 ms waited since arrival · $11 the echo actions ·
// $12 what undoes them.
const RECORD_PLATFORM_EVENT_SQL = `
  WITH arr AS (
    SELECT now() - ($10::double precision * interval '1 millisecond') AS t
  ), ref AS (
    SELECT LEAST(COALESCE($9::timestamptz, arr.t), arr.t) AS t FROM arr
  ), echo AS (
    SELECT 1 FROM site.platform_mod_actions a
     WHERE a.platform = $1 AND a.target_platform_id = $2 AND a.action = ANY($11::text[])
       AND a.created_at > (SELECT t FROM arr) - ${ECHO_WINDOW}
       AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions u
                        WHERE u.platform = a.platform AND u.target_platform_id = a.target_platform_id
                          AND u.action = ANY($12::text[]) AND u.ok AND u.id > a.id AND u.created_at <= (SELECT t FROM ref))
    UNION ALL
    SELECT 1 FROM site.mod_log m
     WHERE m.action = ANY($11::text[]) AND m.created_at > (SELECT t FROM arr) - ${ECHO_WINDOW}
       AND m.performed_by NOT LIKE 'platform:%'
       AND (m.target_id = $3 OR m.target_id IN (SELECT pl.matrix_id FROM site.platform_links pl WHERE pl.canonical_id = $3))
       AND NOT EXISTS (SELECT 1 FROM site.mod_log u
                        WHERE u.target_id = m.target_id AND u.action = ANY($12::text[]) AND u.id > m.id
                          AND u.performed_by NOT LIKE 'platform:%' AND u.created_at <= (SELECT t FROM ref))
    UNION ALL
    SELECT 1 FROM site.platform_mod_events e
     WHERE e.platform = $1 AND e.platform_user_id = $2 AND e.kind = $4
       AND e.created_at > (SELECT t FROM arr) - interval '1 minute'
  ), ends AS (
    SELECT CASE WHEN $4 = 'timeout' AND $6::int IS NOT NULL
                THEN COALESCE($9::timestamptz, (SELECT t FROM arr)) + make_interval(secs => $6::int) END AS at
  ), rec AS (
    INSERT INTO site.mod_log (action, target_id, performed_by, duration_minutes, expires_at, created_at)
    SELECT 'platform_' || $4, $3, 'platform:' || $1,
           CASE WHEN $4 = 'timeout' AND $6::int IS NOT NULL THEN ceil($6::int / 60.0)::int END,
           (SELECT at FROM ends), (SELECT t FROM arr)
     WHERE NOT EXISTS (SELECT 1 FROM echo)
    RETURNING id
  )
  INSERT INTO site.platform_mod_events
    (platform, kind, platform_user_id, canonical_id, username, duration_seconds, expires_at,
     by_platform_user_id, by_name, platform_at, created_at, mod_log_id)
  SELECT $1, $4, $2, $3, $5, $6::int, (SELECT at FROM ends), $7, $8, $9::timestamptz, (SELECT t FROM arr), rec.id FROM rec
  RETURNING id`;

/** A timeout's length in whole seconds, capped at what the platform allows; null when there is none. */
function timeoutSeconds(platform, v) {
  const secs = Number(v);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  return Math.min(Math.round(secs), MAX_TIMEOUT_SECONDS[platform] ?? INT32_MAX, INT32_MAX) || null;
}

/** A short text field from the ingest, or null. */
const shortText = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

function registerChatMod(app, { pool, msgBuffer, broadcast, redactBuffered, touchBuffered, requireInternal, wrap,
  platformEventSettleMs = PLATFORM_EVENT_SETTLE_MS, log = console, config = null, spotlightAutoMs = SPOTLIGHT_AUTO_MS }) {
  const cfg = () => config || require('./instance-config').instanceConfig;
  // The records waiting for their settle (platformEventsSettled: a test waits for them), each with the
  // way to end its wait early (flushPlatformEvents: the drain writes them before the pool ends).
  const pendingEvents = new Set();
  const waiting = new Set();

  /** Record one platform event after the settle; never throws (the mirror already answered). */
  function recordPlatformEvent(e) {
    const p = new Promise((resolve) => {
      const w = { now: () => { clearTimeout(t); waiting.delete(w); resolve(); } };
      const t = setTimeout(w.now, platformEventSettleMs);
      t.unref?.();
      waiting.add(w);
    }).then(() => {
      // One at a time: the same event told twice must see the first one's row.
      const run = writeChain.then(() => writeOne(e));
      writeChain = run.catch(() => {});
      return run;
    }).catch((err) => {
      log.error(`[platform-event] ${e.platform} ${e.kind} user=${e.platformUserId} → the record could not be written: ${err?.code || err?.message || err}`);
    }).finally(() => pendingEvents.delete(p));
    pendingEvents.add(p);
  }
  let writeChain = Promise.resolve();
  async function writeOne(e) {
    const at = e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
    // How long ago it arrived, on this process's monotonic clock: the database turns it into its own time.
    const waitedMs = Math.max(0, performance.now() - e.arrivedMono);
    const r = await pool.query(RECORD_PLATFORM_EVENT_SQL, [e.platform, e.platformUserId, e.canonical, e.kind, e.username,
      e.durationSeconds, e.byId, e.byName, at, waitedMs, ECHO_OF[e.kind], UNDONE_BY[e.kind]]);
    const id = r.rows[0]?.id;
    log.log(`[platform-event] ${e.platform} ${e.kind} user=${e.platformUserId} → ${id ? `recorded #${id}` : "the site's own action, not recorded"}`);
  }

  // The streamer's highlighted message — see POST /chat/spotlight at the bottom. Declared
  // first because the delete/purge routes below clear it when its row goes:
  // a highlight on a deleted message would otherwise sit on stream with
  // nothing under it, and come back on every reconnect.
  // `auto`: the pick was made by recognising a message the streamer read aloud (autoSpotlight below),
  // not by his click; it ends by itself after spotlightAutoMs.
  let spotlight = null;
  let auto = false;
  let autoTimer = null;
  const setSpotlight = (s, isAuto = false) => {
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    spotlight = s;
    auto = !!s && isAuto;
    broadcast({ type: 'spotlight', spotlight });
  };
  const dropSpotlightIf = (hit) => {
    if (spotlight && hit(spotlight.platform, String(spotlight.messageId))) setSpotlight(null);
  };

  // POST /chat/vote — broadcast a vote-score update (Next.js records the vote
  // in site.message_votes first, then calls this to fan the new score out)
  app.post('/chat/vote', requireInternal, wrap(async (req, res) => {
    const { platform, messageId, score } = req.body;
    if (!platform || messageId == null || score == null)
      return res.status(400).json({ error: 'platform, messageId, score required' });
    // Keep the catch-up buffer in sync so new and resuming connections see current scores
    const m = msgBuffer.find(b =>
      b.type === 'message' && b.platform === platform && String(b.id) === String(messageId));
    if (m) { m.score = Number(score); touchBuffered(m); }
    broadcast({ type: 'vote', platform, messageId, score: Number(score) });
    res.json({ ok: true });
  }));

  // POST /chat/sticker-total — the web stored a sticker's total again (a refused boost was released and
  // refunded, web/app/lib/stickerBoostRelease.ts). Ids only: the size is re-read from the row, never
  // taken from the caller. The buffered copy is corrected IN PLACE (its place in chat stays, its seq
  // moves so a resuming socket and a new one get it), and live viewers get a `stickerTotal` frame: the
  // size and nothing else, so the sticker neither moves nor replays its entrance. Nothing new to say
  // (a redelivered call) sends nothing; an unknown sticker is a quiet no. Nothing here moves points.
  app.post('/chat/sticker-total', requireInternal, wrap(async (req, res) => {
    // A safe whole number, given as a number or as digits (never `true`, `1e300` or "1e3").
    const raw = req.body?.messageId;
    const messageId = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return res.status(400).json({ error: 'messageId required' });
    // Read, correct the buffer and broadcast under the sticker's own lock (the one a delivery takes,
    // task 113b): a delivery that commits a newer total waits for this, or this reads its total, so a
    // delivery's frame always comes after this one and an older total never lands over a newer.
    // Nothing slow runs under it: one row read, an in-memory update and a send.
    const client = await pool.connect();
    let rollbackErr = null; // A failed ROLLBACK leaves the transaction's end unconfirmed: release(err) destroys the connection.
    let changed = false;
    try {
      await client.query('BEGIN');
      await client.query(STICKER_TOTAL.lockSql('$1'), [messageId]);
      const { rows } = await client.query(
        `SELECT event_json->'boostCoins' AS total FROM site.chat_messages WHERE id = $1 AND event_kind = 'sticker'`, [messageId]);
      const total = Number(rows[0]?.total);
      const m = rows[0] && Number.isInteger(total)
        ? msgBuffer.find((b) => b.type === 'message' && isNativePlatform(b.platform) && String(b.id) === String(messageId))
        : undefined;
      if (rows[0] && Number.isInteger(total) && !(m && m.boostCoins === total)) {
        if (m) { m.boostCoins = total; touchBuffered(m); }
        broadcast({ type: 'stickerTotal', platform: NATIVE_PLATFORM, messageId, boostCoins: total });
        changed = true;
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch((re) => { rollbackErr = re; });
      throw e;
    } finally {
      client.release(rollbackErr || undefined);
    }
    res.json({ ok: true, changed });
  }));

  // POST /chat/pin — broadcast a pin change (Next.js owns site.pinned_messages;
  // this just fans the new state out). Body: { pin: {...} } to pin, { pin: null }
  // to unpin. Clients fetch the current pin from /api/chat/pin on load, so no
  // catch-up state is kept here.
  app.post('/chat/pin', requireInternal, wrap(async (req, res) => {
    if (!('pin' in (req.body ?? {})))
      return res.status(400).json({ error: 'pin required (object or null)' });
    broadcast({ type: 'pin', pin: req.body.pin });
    res.json({ ok: true });
  }));

  // POST /chat/delete — broadcast a message deletion event (called from Next.js mod actions)
  app.post('/chat/delete', requireInternal, wrap(async (req, res) => {
    const { messageId, platform } = req.body;
    if (!messageId) return res.status(400).json({ error: 'messageId required' });
    // platform is REQUIRED: without it neither DB branch below runs, so the
    // delete would broadcast (clients hide the message) while the row stays
    // un-flagged — served again on history replay and left in the bot's corpus.
    // The web caller always sends it; /chat/platform-delete already requires it.
    if (typeof platform !== 'string' || !platform)
      return res.status(400).json({ error: 'platform required' });
    // Persist for platform messages so the deletion survives a reconnect (native
    // rows live in site.chat_messages and are flagged by the web route).
    // Kept, not removed: mods are shown the struck-out copy; non-mods get nothing.
    if (!isNativePlatform(platform)) {
      await pool.query('UPDATE stream.chat_log SET is_deleted = true WHERE id = $1', [messageId])
        .catch((e) => console.warn('[chat/delete] chat_log flag failed:', e.message));
    } else {
      // Native lines also have a parallel chat_log row (memory corpus) keyed to the
      // site id via platform_msg_id — flag it so deletions stay out of the bot's memory.
      await pool.query(
        `UPDATE stream.chat_log SET is_deleted = true WHERE platform IN ${NATIVE_SQL} AND platform_msg_id = $1`,
        [String(messageId)]
      ).catch((e) => console.warn('[chat/delete] native chat_log flag failed:', e.message));
    }
    // Flag the buffered copy too, so the connect-time history replay reflects the
    // deletion instead of resurrecting the message.
    const b = msgBuffer.find(x => x.type === 'message'
      && String(x.id) === String(messageId)
      && x.platform === platform);
    redactBuffered(b);
    broadcast({ type: 'delete', messageId, platform });
    dropSpotlightIf((p, id) => p === platform && id === String(messageId));
    res.json({ ok: true });
  }));

  /** Record a platform's event for moderators when the site knows the person (a canonical behind
   *  the platform account); else one log line. Ids only in the log. */
  function noteEvent(platform, platformUserId, canonical, kind, body) {
    if (canonical && EVENT_PLATFORMS.has(platform)) {
      recordPlatformEvent({
        platform, platformUserId: String(platformUserId).slice(0, 100), canonical, kind,
        username: shortText(body?.username, 64), durationSeconds: kind === 'timeout' ? timeoutSeconds(platform, body?.durationSeconds) : null,
        byId: shortText(body?.byPlatformUserId, 100), byName: shortText(body?.byName, 64),
        at: shortText(body?.at, 40), arrivedMono: performance.now(),
      });
    } else {
      log.log(`[platform-event] ${platform} ${kind} user=${platformUserId ? String(platformUserId).slice(0, 100) : '?'} → not known here, not recorded`);
    }
  }

  // POST /chat/platform-unban — an UNBAN made ON a platform (Kick's UserUnbannedEvent; Twitch's chat
  // sends none, YouTube's none): recorded for moderators, nothing removed, nothing broadcast. Its own
  // route on purpose: a stream-api without it answers 404, so it can never be taken for a ban.
  // Body: { platform, platformUserId, username?, byPlatformUserId?, byName? }.
  app.post('/chat/platform-unban', requireInternal, wrap(async (req, res) => {
    const platform = typeof req.body?.platform === 'string' ? req.body.platform.toLowerCase().slice(0, 20) : '';
    const platformUserId = req.body?.platformUserId;
    if (!EVENT_PLATFORMS.has(platform) || platformUserId == null || platformUserId === '')
      return res.status(400).json({ error: 'platform (twitch, kick or youtube) and platformUserId required' });
    const l = await pool.query(
      'SELECT canonical FROM stream.links WHERE platform = $1 AND platform_id = $2 LIMIT 1',
      [platform, String(platformUserId)],
    ).catch(() => ({ rows: [] }));
    noteEvent(platform, platformUserId, l.rows[0]?.canonical || null, 'unban', req.body);
    res.json({ ok: true, flagged: 0 });
  }));

  // POST /chat/platform-delete — mirror a moderation event that happened ON a
  // platform (a Twitch/Kick/YouTube mod deleted a message or banned/timed-out a
  // user there) into the site: flag the matching stream.chat_log rows and fan out
  // the SAME delete/purge frames the site's own mod actions use, so the message
  // disappears from the site's chat too. Called by stream-ingest's connectors.
  //
  // Body (one of):
  //   { platform, platformMsgId }               — a single message was deleted
  //   { platform, platformUserId?, username? }  — a user was banned/timed-out
  //     (platforms clear ALL their messages client-side; mirrored by flagging
  //     their recent rows on that platform, purge-style: 24h window, cap 250)
  //
  // Loop-safety: rows already flagged are excluded (NOT is_deleted), so the echo
  // of a SITE-initiated delete/purge fan-out (e.g. purge's 1s Twitch timeout
  // bouncing back as CLEARCHAT) re-flags nothing and broadcasts nothing new.
  app.post('/chat/platform-delete', requireInternal, wrap(async (req, res) => {
    const platform = typeof req.body?.platform === 'string' ? req.body.platform.toLowerCase().slice(0, 20) : '';
    const { platformMsgId, platformUserId, username } = req.body || {};
    if (!platform || isNativePlatform(platform))
      return res.status(400).json({ error: 'a platform other than the site required' });

    // Single message delete — resolve by the platform's own message id.
    if (platformMsgId) {
      const r = await pool.query(
        `UPDATE stream.chat_log SET is_deleted = true
         WHERE platform = $1 AND platform_msg_id = $2 AND NOT is_deleted
         RETURNING id`,
        [platform, String(platformMsgId)]
      );
      for (const row of r.rows) {
        const id = parseInt(row.id, 10);
        const b = msgBuffer.find(x => x.type === 'message' && Number(x.id) === id && x.platform === platform);
        redactBuffered(b);
        broadcast({ type: 'delete', messageId: id, platform });
        dropSpotlightIf((p, sid) => p === platform && sid === String(id));
      }
      if (r.rows.length) log.log(`[platform-delete] ${platform} msg ${platformMsgId} → flagged ${r.rows.length}`);
      return res.json({ ok: true, flagged: r.rows.length });
    }

    // User ban/timeout — clear their recent messages on that platform, the same
    // way the platform's own chat view does. Prefer the platform user id (exact,
    // via the identity graph); fall back to the username the event carried.
    if (!platformUserId && !username)
      return res.status(400).json({ error: 'platformMsgId or platformUserId/username required' });
    // What the platform says it was (task 112). Absent from an older stream-ingest: mirrored as
    // before, recorded nowhere.
    const kind = req.body?.kind;
    if (kind != null && !DELETE_KINDS.has(kind)) return res.status(400).json({ error: 'kind is ban, timeout or removed (an unban: POST /chat/platform-unban)' });
    let canonical = null;
    if (platformUserId) {
      const l = await pool.query(
        'SELECT canonical FROM stream.links WHERE platform = $1 AND platform_id = $2 LIMIT 1',
        [platform, String(platformUserId)]
      ).catch(() => ({ rows: [] }));
      canonical = l.rows[0]?.canonical || null;
    }
    // Recorded for moderators when the site knows the person (a canonical behind the platform account).
    if (kind) noteEvent(platform, platformUserId, canonical, kind, req.body);
    const byUser = canonical
      ? { cond: 'user_id = $2', val: canonical }
      : { cond: 'LOWER(username) = LOWER($2)', val: String(username || '').replace(/^@/, '') };
    if (!byUser.val) return res.json({ ok: true, flagged: 0 });
    const r = await pool.query(
      `UPDATE stream.chat_log SET is_deleted = true
       WHERE id IN (
         SELECT id FROM stream.chat_log
         WHERE platform = $1 AND ${byUser.cond} AND NOT is_deleted
           AND created_at > NOW() - INTERVAL '24 hours'
         ORDER BY created_at DESC LIMIT 250
       )
       RETURNING id`,
      [platform, byUser.val]
    );
    const items = r.rows.map((row) => ({ platform, id: parseInt(row.id, 10) }));
    if (items.length) {
      const keys = new Set(items.map(i => `${i.platform}:${i.id}`));
      for (const b of msgBuffer) {
        if (b.type === 'message' && keys.has(`${b.platform}:${b.id}`)) redactBuffered(b);
      }
      broadcast({ type: 'purge', ids: items, batchId: null });
      dropSpotlightIf((p, id) => keys.has(`${p}:${id}`));
      // Ids only: the name the platform sent never reaches the log.
      log.log(`[platform-delete] ${platform} user ${platformUserId ? String(platformUserId).slice(0, 100) : '?'} banned there → flagged ${items.length}`);
    }
    res.json({ ok: true, flagged: items.length });
  }));

  // POST /chat/purge — bulk-flag a purge's messages and broadcast ONE frame.
  // Called by the web /api/mod/purge route, which already flagged the native
  // site.chat_messages rows and bounded the list (≤500). Items are the same
  // (platform, id) pairs clients key messages by: native items carry the site
  // id (their parallel chat_log row is keyed via platform_msg_id), platform items
  // carry the chat_log id directly.
  app.post('/chat/purge', requireInternal, wrap(async (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
    if (items.length === 0) return res.status(400).json({ error: 'items required' });
    const batchId = req.body?.batchId || null;

    const nativeIds = items.filter(i => isNativePlatform(i.platform)).map(i => String(i.id));
    const platIds = items.filter(i => !isNativePlatform(i.platform)).map(i => Number(i.id)).filter(Number.isFinite);
    if (platIds.length) {
      await pool.query('UPDATE stream.chat_log SET is_deleted = true WHERE id = ANY($1)', [platIds])
        .catch((e) => console.warn('[chat/purge] chat_log flag failed:', e.message));
    }
    if (nativeIds.length) {
      await pool.query(
        `UPDATE stream.chat_log SET is_deleted = true WHERE platform IN ${NATIVE_SQL} AND platform_msg_id = ANY($1)`,
        [nativeIds]
      ).catch((e) => console.warn('[chat/purge] native chat_log flag failed:', e.message));
    }

    // Flag buffered copies so the connect-time history replay reflects the purge.
    const keys = new Set(items.map(i => `${i.platform}:${i.id}`));
    for (const b of msgBuffer) {
      if (b.type === 'message' && keys.has(`${b.platform}:${b.id}`)) redactBuffered(b);
    }

    broadcast({ type: 'purge', ids: items, batchId });
    dropSpotlightIf((p, id) => keys.has(`${p}:${id}`));
    res.json({ ok: true, count: items.length });
  }));

  // POST /chat/settings — broadcast a native chat-settings change (slow mode) so
  // every open client updates live. The setting itself lives in site.chat_settings
  // (written + enforced by the web app); stream-api only fans the change out.
  // A frame carries what changed: slowModeSeconds, and the room's GIF settings — gifMode (who may send
  // GIFs; `off` = chat draws none), gifGapSeconds (one person's wait between GIFs), gifRating (the
  // highest rating a GIF search returns) — any of them.
  app.post('/chat/settings', requireInternal, wrap(async (req, res) => {
    const frame = { type: 'chat_settings' };
    if (req.body?.slowModeSeconds !== undefined) {
      const slowModeSeconds = Number(req.body.slowModeSeconds);
      if (!Number.isFinite(slowModeSeconds) || slowModeSeconds < 0)
        return res.status(400).json({ error: 'slowModeSeconds must be a number of seconds' });
      frame.slowModeSeconds = Math.round(slowModeSeconds);
    }
    if (req.body?.gifMode !== undefined) {
      if (!GIF_MODES.has(req.body.gifMode)) return res.status(400).json({ error: 'gifMode must be off, subscribers or everyone' });
      frame.gifMode = req.body.gifMode;
    }
    if (req.body?.gifGapSeconds !== undefined) {
      const g = req.body.gifGapSeconds;
      if (!Number.isInteger(g) || g < 0 || g > GIF_GAP_MAX) return res.status(400).json({ error: `gifGapSeconds must be 0–${GIF_GAP_MAX} seconds` });
      frame.gifGapSeconds = g;
    }
    if (req.body?.gifRating !== undefined) {
      if (!GIF_RATINGS.has(req.body.gifRating)) return res.status(400).json({ error: 'gifRating must be g, pg, pg-13 or r' });
      frame.gifRating = req.body.gifRating;
    }
    if (Object.keys(frame).length === 1) return res.status(400).json({ error: 'slowModeSeconds or a GIF setting required' });
    broadcast(frame);
    res.json({ ok: true });
  }));


  // POST /chat/announce — a mod's announcement (web /api/mod/announce owns WHO may send it and
  // writes site.mod_log). Fanned out once, never buffered: a late joiner does not get it.
  app.post('/chat/announce', requireInternal, wrap(async (req, res) => {
    const b = req.body ?? {};
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > ANNOUNCE_MAX) return res.status(400).json({ error: `text required (1–${ANNOUNCE_MAX} characters)` });
    const id = typeof b.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(b.id) ? b.id : null;
    if (!id) return res.status(400).json({ error: 'id required' });
    const by = typeof b.by === 'string' ? b.by.trim().slice(0, 64) : '';
    broadcast({ type: 'announce', id, text, by, at: Date.now() });
    res.json({ ok: true });
  }));

  // POST /chat/badges-changed — transient nudge telling chat clients to refetch the
  // badge map (an admin re-pointed the Supporter badge, or an entitlement changed).
  // Not buffered: a late joiner fetches fresh badges on load anyway.
  app.post('/chat/badges-changed', requireInternal, wrap(async (req, res) => {
    broadcast({ type: 'badges_changed' });
    res.json({ ok: true });
  }));

  // POST /chat/spotlight — the streamer's "highlight": the ONE message being
  // answered on stream, shown to everyone with the highlight-card look. The
  // web route (app/api/chat/spotlight, admin-gated) owns WHO may set it; this
  // just fans the pick out and keeps it for connecting clients. Body:
  // { spotlight: { platform, messageId } } to set, { spotlight: null } to clear.
  // In memory only — a click while talking, nothing to keep across a restart —
  // and replayed on connect through ws-hub's connectFrames (spotlightFrame
  // below, wired in index.js), so a reloaded OBS source paints it at once.
  // (`spotlight` itself is declared at the top of this function.)
  app.post('/chat/spotlight', requireInternal, wrap(async (req, res) => {
    if (!('spotlight' in (req.body ?? {})))
      return res.status(400).json({ error: 'spotlight required (object or null)' });
    const s = req.body.spotlight;
    if (s !== null) {
      if (!s || typeof s !== 'object' || typeof s.platform !== 'string' || !s.platform || s.messageId == null)
        return res.status(400).json({ error: 'spotlight needs platform and messageId' });
      setSpotlight({ platform: s.platform, messageId: s.messageId });
    } else {
      setSpotlight(null);
    }
    res.json({ ok: true });
  }));

  return {
    /** The connect-time replay of the current pick — ALWAYS a frame, `null`
     *  inside when nothing is picked: a client that reconnects after the pick
     *  was cleared (or after a restart, which forgets it) must be told, or it
     *  keeps painting the old highlight — on stream — until the next pick. */
    spotlightFrame: () => ({ type: 'spotlight', spotlight }),
    /** A message the streamer read aloud (captions.js): the highlight exactly as his click makes it,
     *  unless a pick he clicked stands or the highlight is switched off (`chat.spotlight.off`, the
     *  same switch as the click's). It ends by itself after 30 s if nothing replaced it. */
    autoSpotlight: ({ platform, messageId }) => {
      if (spotlight && !auto) return false;
      let off = false;
      try { off = cfg().get('chat.spotlight.off') === true; } catch { /* unread settings: the default, on */ }
      if (off) return false;
      setSpotlight({ platform, messageId }, true);
      const pick = spotlight;
      autoTimer = setTimeout(() => { autoTimer = null; if (spotlight === pick) setSpotlight(null); }, spotlightAutoMs);
      autoTimer.unref?.();
      return true;
    },
    /** Resolves once every platform event received so far is recorded (or matched as an echo). */
    platformEventsSettled: async () => { while (pendingEvents.size) await Promise.all([...pendingEvents]); },
    /** The drain (index.js shutdown): write every waiting record NOW, matched against the site's own
     *  echo as far as it is written (the site's mod-log row comes before its fan-out, so a site
     *  action's echo is still matched), while the pool is open. A crash inside the wait loses them. */
    flushPlatformEvents: async () => {
      for (const w of [...waiting]) w.now();
      while (pendingEvents.size) await Promise.all([...pendingEvents]);
    },
  };
}

module.exports = { registerChatMod };
