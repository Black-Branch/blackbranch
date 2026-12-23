// PeerTube (the `peertube` module): the site's one client of the owner's PeerTube, and the sweep
// that places its recordings on each stream's timeline (stream.recording_pieces, v200).
//
// SIGN-IN. connect() asks the instance for its local OAuth client (/oauth-clients/local) and signs
// in once with the channel owner's username and password (the password grant). The password is
// used for that one request and never stored; the row in stream.platform_credentials keeps the
// client and the tokens, encrypted with INSTANCE_MASTER_KEY (instance-config.js encryptSecret).
// call() refreshes the access token when it has expired or a request answers 401, and stores the
// refresh token PeerTube rotates with it. A REFUSED refresh (the token endpoint answers 400/401)
// signs the link out: the tokens are cleared, ONE alarm is raised (notify.js), and every call
// refuses until the owner connects again. A refresh that only failed to arrive changes nothing.
//
// THE SWEEP (every 10 minutes while no stream is live, and once when one ends; YouTube's and
// Twitch's recordings are stream-clock.js's, which runs whether or not this module does):
//   • PeerTube: for each live of the channel, its sessions (/videos/live/{id}/sessions); a session
//     whose replay video is PUBLISHED and PUBLIC or UNLISTED becomes a piece (reported start and
//     end = the session's startDate and endDate, length = the replay's duration; v201) on the
//     stream.sessions row its span overlaps most (stream-clock.js streamFor). No overlap = not a
//     stream (a test push): ignored. While `platform.peertube.restrictEmbeds` is on (the default),
//     a new piece is set to be embeddable on the site's own domain only (/videos/{id}/embed-privacy:
//     policy 2, the allowlist; PeerTube 9 has no instance-wide embed default, so this is per video).
//     Off: no embed-privacy call at all; what is already set on PeerTube stays.
//   • the PeerTube pieces of the last 30 days, and the 20 older ones checked longest ago, are
//     checked again: 404, private or internal = not present; public or unlisted again = present.
// Upserts on (platform, recording_id): running it twice writes nothing new.
//
// Routes (requireSecret; mounted only while the module is on): POST /peertube/connect,
// POST /peertube/disconnect, GET /peertube/status (the doctor's check), POST /peertube/chapters (web
// writes a recording's chapters).
'use strict';

const { encryptSecret, decryptSecret, readMasterKey } = require('./instance-config');
const { streamFor } = require('./stream-clock');
const { STREAM_CLOCK } = require('./streamClock.generated.js');

const SWEEP_MS = 10 * 60_000;
const RECHECK_DAYS = 30;
const TIMEOUT_MS = 15_000;
/** Refresh this long before PeerTube's own expiry, so a request never carries a token that dies on the way. */
const EXPIRY_SLACK_MS = 60_000;
const PLATFORM = 'peertube';
/** PeerTube's video state "Published" (VideoState 1). */
const PUBLISHED = 1;
/** PeerTube's video privacy "Public" (1) and "Unlisted" (2): the replays the site plays. Private (3),
 *  Internal (4) and password-protected (5) are not. */
const PLAYABLE = new Set([1, 2]);
/** Each sweep also rechecks this many PeerTube pieces older than RECHECK_DAYS, the longest unchecked
 *  first: an old replay deleted or made private drops out over time, a few requests a sweep. */
const RECHECK_OLDER = 20;
/** Embed privacy policy 2: only the domains in the allowlist may embed. */
const EMBED_ALLOWLIST = 2;

class SignedOut extends Error {
  constructor() { super('PeerTube is not connected'); this.code = 'signed_out'; }
}

const aad = (col) => `${PLATFORM}.${col}`;

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {{ get(key: string): unknown }} [o.config]  the settings layer (instance-config.js)
 * @param {Buffer|null} [o.masterKey]  INSTANCE_MASTER_KEY; null = none set (connect refuses)
 * @param {typeof fetch} [o.fetch]
 * @param {(key: string, title: string, body: string) => void} [o.notify]  notify.js
 * @param {() => number} [o.now]  ms clock (tests)
 * @param {number} [o.sweepMs]
 */
function createPeerTube({
  pool, config = null, masterKey = readMasterKey(process.env).key, fetch: doFetch = globalThis.fetch,
  notify = (...a) => require('./notify.js').notify(...a), now = Date.now, log = console, sweepMs = SWEEP_MS,
} = {}) {
  const cfg = () => config || require('./instance-config').instanceConfig;
  const setting = (key) => { try { return String(cfg().get(key) ?? '').trim(); } catch { return ''; } };
  const base = () => setting('platform.peertube.url').replace(/\/+$/, '');
  const channel = () => setting('platform.peertube.channel');
  /** `platform.peertube.restrictEmbeds`: on unless switched off. */
  const restrictOn = () => { try { return cfg().get('platform.peertube.restrictEmbeds') !== false; } catch { return true; } };

  let running = false;
  // Set by stop(): a sweep in flight stops between requests, so a shutdown waits for one request at most.
  let stopping = false;
  let timer = null;
  let first = null;    // the first tick, on a zero-delay timer
  let ticking = null;  // a tick in flight
  let sweeping = null;
  let refreshing = null;

  // ── HTTP ──
  async function request(method, url, { token = null, json, form } = {}) {
    const headers = { accept: 'application/json' };
    let body;
    if (token) headers.authorization = `Bearer ${token}`;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    // A FormData is sent as multipart; fetch writes the content type with its boundary.
    else if (json instanceof FormData) body = json;
    else if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    const res = await doFetch(url, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: res.status, body: parsed };
  }

  // ── the stored sign-in ──
  async function readRow() {
    const r = await pool.query('SELECT * FROM stream.platform_credentials WHERE platform = $1', [PLATFORM]);
    const row = r.rows[0];
    if (!row || !row.refresh_token || !masterKey) return null;
    // The tokens belong to the PeerTube they were made on: another address in the setting reads as
    // signed out, so no token or client secret is ever sent to it.
    if (!row.origin || row.origin !== base()) return null;
    try {
      return {
        origin: row.origin,
        clientId: row.client_id,
        clientSecret: decryptSecret(aad('client_secret'), row.client_secret, masterKey),
        refreshToken: decryptSecret(aad('refresh_token'), row.refresh_token, masterKey),
        refreshStored: row.refresh_token,
        accessToken: row.access_token ? decryptSecret(aad('access_token'), row.access_token, masterKey) : null,
        expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : 0,
        account: row.account,
        embedDomain: row.embed_domain,
      };
    } catch (e) {
      log.warn(`[peertube] the stored sign-in will not decrypt (${e.message}); connect again`);
      return null;
    }
  }

  const enc = (col, v) => encryptSecret(aad(col), v, masterKey);

  /** The token answer → the row's token columns. */
  function tokenCols(t) {
    if (typeof t?.access_token !== 'string' || typeof t?.refresh_token !== 'string') throw new Error('PeerTube answered without tokens');
    const ttl = Number(t.expires_in);
    return {
      access: enc('access_token', t.access_token),
      refresh: enc('refresh_token', t.refresh_token),
      expiresAt: new Date(now() + (Number.isFinite(ttl) && ttl > 0 ? ttl * 1000 : 0)),
    };
  }

  /**
   * Sign in with the password grant and store the client and the tokens (never the password).
   * @returns {Promise<{ ok: true, account: string } | { ok: false, status: number, error: string }>}
   */
  async function connect({ url = base(), username, password, embedDomain = null }) {
    if (!masterKey) return { ok: false, status: 409, error: 'this server has no INSTANCE_MASTER_KEY to keep the sign-in with' };
    const origin = String(url || '').replace(/\/+$/, '');
    if (!origin) return { ok: false, status: 409, error: 'set the PeerTube address first' };
    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      return { ok: false, status: 400, error: 'a username and a password are needed' };
    }
    let client;
    try { client = await request('GET', `${origin}/api/v1/oauth-clients/local`); } catch (e) {
      return { ok: false, status: 502, error: `PeerTube did not answer (${e.message})` };
    }
    if (client.status !== 200 || typeof client.body?.client_id !== 'string' || typeof client.body?.client_secret !== 'string') {
      return { ok: false, status: 502, error: `PeerTube's sign-in client could not be read (${client.status})` };
    }
    let tok;
    try {
      tok = await request('POST', `${origin}/api/v1/users/token`, { form: {
        client_id: client.body.client_id, client_secret: client.body.client_secret,
        grant_type: 'password', username: username.trim(), password,
      } });
    } catch (e) { return { ok: false, status: 502, error: `PeerTube did not answer (${e.message})` }; }
    if (tok.status === 400 || tok.status === 401) return { ok: false, status: 400, error: 'PeerTube refused that username or password' };
    if (tok.status !== 200) return { ok: false, status: 502, error: `PeerTube answered ${tok.status}` };
    let cols;
    try { cols = tokenCols(tok.body); } catch (e) { return { ok: false, status: 502, error: e.message }; }
    const domain = typeof embedDomain === 'string' && embedDomain.trim() ? embedDomain.trim().toLowerCase() : null;
    await pool.query(
      `INSERT INTO stream.platform_credentials
         (platform, client_id, client_secret, refresh_token, access_token, expires_at, account, origin, embed_domain, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (platform) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret = EXCLUDED.client_secret,
         refresh_token = EXCLUDED.refresh_token, access_token = EXCLUDED.access_token, expires_at = EXCLUDED.expires_at,
         account = EXCLUDED.account, origin = EXCLUDED.origin, embed_domain = EXCLUDED.embed_domain, updated_at = now()`,
      [PLATFORM, client.body.client_id, enc('client_secret', client.body.client_secret), cols.refresh, cols.access,
        cols.expiresAt, username.trim(), origin, domain]);
    log.log(`[peertube] connected as ${username.trim()}`);
    return { ok: true, account: username.trim() };
  }

  /** Forget the sign-in (the recordings already found are kept). */
  async function disconnect() {
    await pool.query('DELETE FROM stream.platform_credentials WHERE platform = $1', [PLATFORM]);
  }

  /** Swap the refresh token for new tokens. A refusal signs the link out (one alarm). */
  function refresh(row) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const t = await request('POST', `${row.origin}/api/v1/users/token`, { form: {
        client_id: row.clientId, client_secret: row.clientSecret, grant_type: 'refresh_token', refresh_token: row.refreshToken,
      } });
      if (t.status === 400 || t.status === 401) {
        // Only the call that clears THIS token alarms: a second refusal finds it gone.
        const r = await pool.query(
          `UPDATE stream.platform_credentials SET refresh_token = NULL, access_token = NULL, expires_at = NULL, updated_at = now()
            WHERE platform = $1 AND refresh_token = $2`, [PLATFORM, row.refreshStored]);
        if (r.rowCount > 0) {
          log.warn('[peertube] PeerTube refused the stored sign-in: signed out until it is connected again');
          notify('peertube.signedout', 'PeerTube signed out',
            'PeerTube refused the site\'s sign-in. Past streams are not read from it until it is connected again in the Admin Panel.');
        }
        throw new SignedOut();
      }
      if (t.status !== 200) throw new Error(`PeerTube's token endpoint answered ${t.status}`);
      const cols = tokenCols(t.body);
      // Compare-and-set on the token just spent: a connect that landed meanwhile keeps its tokens.
      await pool.query(
        `UPDATE stream.platform_credentials SET refresh_token = $2, access_token = $3, expires_at = $4, updated_at = now()
          WHERE platform = $1 AND refresh_token = $5`, [PLATFORM, cols.refresh, cols.access, cols.expiresAt, row.refreshStored]);
      return t.body.access_token;
    })();
    return refreshing.finally(() => { refreshing = null; });
  }

  /**
   * One signed-in request to PeerTube's API. `path` starts with /api/v1/.
   * Throws SignedOut (err.code 'signed_out') while there is no sign-in.
   * @returns {Promise<{ status: number, body: any }>}
   */
  async function call(method, path, body) {
    const row = await readRow();
    if (!row) throw new SignedOut();
    let token = row.accessToken && row.expiresAt - EXPIRY_SLACK_MS > now() ? row.accessToken : await refresh(row);
    let res = await request(method, `${row.origin}${path}`, { token, json: body });
    if (res.status === 401) {
      const again = await readRow();
      if (!again) throw new SignedOut();
      token = again.accessToken && again.accessToken !== token && again.expiresAt - EXPIRY_SLACK_MS > now() ? again.accessToken : await refresh(again);
      res = await request(method, `${again.origin}${path}`, { token, json: body });
    }
    return res;
  }

  // ── the sweep ──
  async function restrictEmbed(uuid, domain) {
    if (!domain || !restrictOn()) return false;
    const r = await call('PUT', `/api/v1/videos/${encodeURIComponent(uuid)}/embed-privacy`, { policy: EMBED_ALLOWLIST, domains: [domain] });
    if (r.status >= 300) log.warn(`[peertube] embed restriction on a recording answered ${r.status}`);
    return r.status < 300;
  }

  /** true / false, or null when PeerTube did not say (a non-200). */
  async function embedRestricted(uuid, domain) {
    const r = await call('GET', `/api/v1/videos/${encodeURIComponent(uuid)}/embed-privacy`);
    if (r.status !== 200) return null;
    const id = r.body?.policy?.id;
    const domains = Array.isArray(r.body?.domains) ? r.body.domains.map((d) => String(d).toLowerCase()) : [];
    return id === EMBED_ALLOWLIST && !!domain && domains.length > 0 && domains.every((d) => d === domain);
  }

  async function sweepPeerTube(row) {
    const ch = channel();
    if (!ch) return { written: 0 };
    const known = new Set((await pool.query(
      `SELECT recording_id FROM stream.recording_pieces WHERE platform = $1`, [PLATFORM])).rows.map((x) => x.recording_id));
    const lives = await call('GET', `/api/v1/users/me/videos?isLive=true&count=100&channelNameOneOf=${encodeURIComponent(ch)}`);
    if (lives.status !== 200) throw new Error(`PeerTube's video list answered ${lives.status}`);
    let written = 0;
    for (const live of Array.isArray(lives.body?.data) ? lives.body.data : []) {
      if (stopping) return { written };
      if (!live?.isLive) continue;
      const s = await call('GET', `/api/v1/videos/live/${encodeURIComponent(live.uuid ?? live.id)}/sessions`);
      if (s.status !== 200) continue;
      for (const session of Array.isArray(s.body?.data) ? s.body.data : []) {
        if (stopping) return { written };
        const uuid = session?.replayVideo?.uuid;
        const start = Date.parse(session?.startDate);
        if (!uuid || known.has(uuid) || !Number.isFinite(start)) continue;
        const v = await call('GET', `/api/v1/videos/${encodeURIComponent(uuid)}`);
        if (v.status !== 200 || v.body?.state?.id !== PUBLISHED || v.body?.isLive || !PLAYABLE.has(v.body?.privacy?.id)) continue;
        const length = Number(v.body.duration);
        if (!Number.isFinite(length) || length <= 0) continue;
        const endedAt = Date.parse(session.endDate);
        const ended = Number.isFinite(endedAt) && endedAt > start ? endedAt : null;
        const streamId = await streamFor(pool, new Date(start), new Date(ended ?? start + length * 1000));
        if (!streamId) continue;
        // PeerTube's session start and end are its reported start and end (stream-clock.js marks
        // the piece unsure when its length does not add up to them). A first frame measured by its
        // sound (v211) is cleared when the reported start or the length changes: it is heard again.
        const unsure = STREAM_CLOCK.unsure({ platform: PLATFORM, reportedStart: start, reportedEnd: ended, length });
        const moved = `(recording_pieces.reported_start_at IS DISTINCT FROM EXCLUDED.reported_start_at
                        OR recording_pieces.length_s IS DISTINCT FROM EXCLUDED.length_s)`;
        await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, reported_end_at, length_s, unsure, present, checked_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true, now())
           ON CONFLICT (platform, recording_id) DO UPDATE SET stream_id = EXCLUDED.stream_id,
             reported_start_at = EXCLUDED.reported_start_at, reported_end_at = EXCLUDED.reported_end_at,
             length_s = EXCLUDED.length_s, unsure = EXCLUDED.unsure, present = true, checked_at = now(),
             first_frame_at = CASE WHEN ${moved} THEN NULL ELSE recording_pieces.first_frame_at END,
             first_frame_by = CASE WHEN ${moved} THEN NULL ELSE recording_pieces.first_frame_by END,
             first_frame_margin_s = CASE WHEN ${moved} THEN NULL ELSE recording_pieces.first_frame_margin_s END,
             hearing_tries = CASE WHEN ${moved} THEN 0 ELSE recording_pieces.hearing_tries END`,
          [streamId, PLATFORM, uuid, new Date(start), ended === null ? null : new Date(ended), length, unsure]);
        known.add(uuid);
        written += 1;
        await restrictEmbed(uuid, row.embedDomain).catch((e) => log.warn(`[peertube] embed restriction: ${e.message}`));
      }
    }
    // The last 30 days again, and the RECHECK_OLDER older pieces checked longest ago: gone, private
    // or internal = not present; there and public or unlisted = present, and (the switch on) still
    // embeddable here only.
    const recent = await pool.query(
      `(SELECT recording_id FROM stream.recording_pieces
         WHERE platform = $1 AND reported_start_at > now() - make_interval(days => $2))
       UNION
       (SELECT recording_id FROM stream.recording_pieces
         WHERE platform = $1 AND NOT (reported_start_at > now() - make_interval(days => $2))
         ORDER BY checked_at, id LIMIT $3)`, [PLATFORM, RECHECK_DAYS, RECHECK_OLDER]);
    for (const { recording_id: uuid } of recent.rows) {
      if (stopping) break;
      const v = await call('GET', `/api/v1/videos/${encodeURIComponent(uuid)}`);
      if (v.status !== 200 && v.status !== 404) continue;
      const present = v.status === 200 && PLAYABLE.has(v.body?.privacy?.id);
      await pool.query(
        `UPDATE stream.recording_pieces SET present = $3, checked_at = now() WHERE platform = $1 AND recording_id = $2`,
        [PLATFORM, uuid, present]);
      if (present && row.embedDomain && restrictOn() && (await embedRestricted(uuid, row.embedDomain)) === false) await restrictEmbed(uuid, row.embedDomain);
    }
    return { written };
  }

  /** One sweep; a second call while one runs joins it. */
  function sweep() {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      const row = base() && !stopping ? await readRow() : null;
      if (!row) return { peertube: 0 };
      try {
        const { written } = await sweepPeerTube(row);
        return { peertube: written };
      } catch (e) {
        if (e instanceof SignedOut) return { peertube: 0 };
        throw e;
      }
    })();
    return sweeping.finally(() => { sweeping = null; });
  }

  async function isLive() {
    const r = await pool.query('SELECT 1 FROM stream.sessions WHERE ended_at IS NULL LIMIT 1');
    return r.rowCount > 0;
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
      if (await isLive()) return;
      if (stopping) return;
      const r = await sweep();
      if (r.peertube) log.log(`[peertube] sweep: ${r.peertube} PeerTube recordings placed`);
    } catch (e) { log.warn(`[peertube] sweep failed: ${e.message}`); }
  }

  // ── the doctor's check ──
  async function status() {
    // restrictEmbeds: the switch. Off, the embeds are not asked about and not judged.
    const out = { reachable: false, signedIn: false, account: null, channelFound: false, restrictEmbeds: restrictOn(), embedsRestricted: false };
    const origin = base();
    if (!origin) return out;
    try { out.reachable = (await request('GET', `${origin}/api/v1/config`)).status === 200; } catch { return out; }
    const row = await readRow();
    if (!row) return out;
    try {
      const me = await call('GET', '/api/v1/users/me');
      out.signedIn = me.status === 200;
      out.account = out.signedIn ? (me.body?.username ?? row.account) : null;
      const ch = channel();
      out.channelFound = !!ch && (await call('GET', `/api/v1/video-channels/${encodeURIComponent(ch)}`)).status === 200;
      if (!out.restrictEmbeds) return out;
      // The pieces the sweep rechecks (the last 30 days), so the check stays short as recordings
      // pile up; one PeerTube does not answer for is unknown (null), never "not restricted".
      const pieces = await pool.query(
        `SELECT recording_id FROM stream.recording_pieces
          WHERE platform = $1 AND present AND reported_start_at > now() - make_interval(days => $2)`, [PLATFORM, RECHECK_DAYS]);
      let verdict = row.embedDomain ? true : false;
      for (const p of pieces.rows) {
        if (verdict === false) break;
        const one = await embedRestricted(p.recording_id, row.embedDomain);
        if (one === false) verdict = false;
        else if (one === null) verdict = null;
      }
      out.embedsRestricted = verdict;
    } catch (e) {
      if (!(e instanceof SignedOut)) log.warn(`[peertube] status: ${e.message}`);
      // Signed in, then PeerTube stopped answering: the embeds are unknown, never "not restricted".
      if (out.signedIn) out.embedsRestricted = null;
    }
    return out;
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

  /** Stop the timer and any sweep at its next request; resolves once the request and a token refresh
   *  in flight have finished writing (the caller ends the pool after it, so a token PeerTube already
   *  rotated is never lost). */
  function stop() {
    running = false;
    stopping = true;
    if (timer) clearInterval(timer);
    clearTimeout(first);
    timer = null;
    return Promise.allSettled([ticking, sweeping, refreshing].filter(Boolean)).then(() => {});
  }

  /** lifecycle's onStreamEnd: one sweep, when the module runs. Never throws. It always writes one
   *  journal line, placed or not, so the after-stream read can tell the sweep ran (2026-12-16; the
   *  timer's sweep logs only when it placed something). The promise is the caller's to ignore. */
  function streamEnded() {
    if (!running) return Promise.resolve();
    return sweep().then(
      (r) => log.log(`[peertube] sweep at stream end: ${r.peertube} PeerTube recordings placed`),
      (e) => log.warn(`[peertube] sweep at stream end failed: ${e.message}`));
  }

  /**
   * Write one recording's chapters (web's streamChapters.ts times them from the recording's first
   * frame). Only a present PeerTube piece of the site's is written; PeerTube's list is replaced whole.
   * @returns {Promise<{ status: number, error?: string }>}
   */
  async function writeChapters(uuid, chapters) {
    const list = Array.isArray(chapters) ? chapters : null;
    if (typeof uuid !== 'string' || !uuid || !list || list.length > 200
      || !list.every((c) => Number.isInteger(c?.timecode) && c.timecode >= 0 && typeof c?.title === 'string' && c.title.trim())) {
      return { status: 400, error: 'the body must be { uuid, chapters: [{ timecode, title }] }' };
    }
    const known = await pool.query(
      `SELECT 1 FROM stream.recording_pieces WHERE platform = $1 AND recording_id = $2 AND present`, [PLATFORM, uuid]);
    if (known.rowCount === 0) return { status: 404, error: 'not a recording of this site' };
    let r;
    try {
      r = await call('PUT', `/api/v1/videos/${encodeURIComponent(uuid)}/chapters`,
        { chapters: list.map((c) => ({ timecode: c.timecode, title: c.title.trim().slice(0, 100) })) });
    } catch (e) {
      if (e instanceof SignedOut) return { status: 409, error: e.message };
      return { status: 502, error: `PeerTube did not answer (${e.message})` };
    }
    if (r.status >= 300) {
      log.warn(`[peertube] chapters on a recording answered ${r.status}`);
      return { status: 502, error: `PeerTube answered ${r.status}` };
    }
    return { status: 200 };
  }

  // requireSecret, not requireInternal: connect takes a password (auth.js — routes that accept or
  // return secret material are by secret only).
  function registerRoutes(app, { requireSecret, wrap }) {
    // POST /peertube/connect { username, password, embedDomain } — sign in once; the password is not kept.
    app.post('/peertube/connect', requireSecret, wrap(async (req, res) => {
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const r = await connect({ username: b.username, password: b.password, embedDomain: b.embedDomain });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      res.json({ ok: true, account: r.account });
      sweep().catch((e) => log.warn(`[peertube] sweep after connect failed: ${e.message}`));
    }));
    // POST /peertube/disconnect — forget the sign-in.
    app.post('/peertube/disconnect', requireSecret, wrap(async (_req, res) => {
      await disconnect();
      res.json({ ok: true });
    }));
    // POST /peertube/chapters { uuid, chapters: [{ timecode, title }] } — web's chapters route, one
    // call per recording.
    app.post('/peertube/chapters', requireSecret, wrap(async (req, res) => {
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const r = await writeChapters(b.uuid, b.chapters);
      if (r.error) return res.status(r.status).json({ error: r.error });
      res.json({ ok: true });
    }));
    // GET /peertube/status — { reachable, signedIn, account, channelFound, restrictEmbeds, embedsRestricted }.
    app.get('/peertube/status', requireSecret, wrap(async (_req, res) => {
      res.json(await status());
    }));
  }

  /** One request without a sign-in to the PeerTube in the setting (a public video answers without a
   *  token; the hearing, recording-hearing.js). `path` starts with /api/v1/. Throws when no address
   *  is set. @returns {Promise<{ status: number, body: any }>} */
  async function readPublic(path) {
    const origin = base();
    if (!origin) throw new Error('no PeerTube address is set');
    return request('GET', `${origin}${path}`);
  }

  return { connect, disconnect, call, readPublic, origin: base, sweep, status, start, stop, streamEnded, registerRoutes, running: () => running };
}

module.exports = { createPeerTube, SignedOut };
