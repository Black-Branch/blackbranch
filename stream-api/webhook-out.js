// The webhook output (ADR 0147): the site's alerts, sent as signed HTTP POSTs to the addresses an
// admin added in Admin Panel → Utility → Webhooks. The `webhooks` module (config/modules.mjs), off
// on a fresh install.
//
// Contract, the same as obs.js and tts.js held: best-effort, and NEVER in the way. emit() is
// synchronous, returns at once and never throws; the money is already banked and the card already
// shown when it is called. A slow, failing or unreachable endpoint costs a row in its own log and
// nothing else — not an alert, the bar, the timer or the ledger (money-replay.db.test.js proves it).
//
// Delivery: one queue per endpoint (its pending rows in stream.webhook_deliveries, so a restart
// resumes them), one request in flight per endpoint, so a slow one never holds up another. A
// failure is tried again on RETRY_MS (5 tries over about an hour), then the row is `failed`. A
// queue past MAX_PENDING drops the newest event (counted, not stored). The log keeps the newest
// LOG_KEEP finished rows per endpoint. Delivery is at least once: a crash mid-request sends that
// row again after the restart, so a receiver dedupes on X-BlackBranch-Delivery.
//
// Where it may connect: https only, and never an address the shared rule refuses (the backup
// target's — config/address-rule.mjs). The name is resolved and judged at every attempt and the
// request goes to the address that was judged, so a name re-pointed between the check and the
// connection (rebinding) cannot move it. Redirects are failures, never followed.
//
// Signing, like Stripe's: X-BlackBranch-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
// "<t>.<body>">. Each endpoint's secret is RANDOM (crypto.randomBytes, on add and on rotate) and
// stored encrypted under INSTANCE_MASTER_KEY like every stored credential (instance-config.js's
// cipher, the row's id as the authenticated data, so a ciphertext moved onto another row fails).
// Nothing derives it, so an endpoint made again under a reused id, or any row, never yields a
// secret that was rotated away. It is shown once, in the answer that made it.

'use strict';
const crypto = require('crypto');
const dns = require('dns');
const https = require('https');
const { ADDRESS_RULE } = require('./addressRule.generated');
const { publicIdFor } = require('./pseudonym');
const { isNativePlatform } = require('./native-platform');
const { encryptSecret, decryptSecret, readMasterKey } = require('./instance-config');

/** The events an endpoint can take — the ONE list (the Admin page reads it from GET /webhooks).
 *  webhook-out.test.js holds it to its emitters: every entry is emitted somewhere, and every
 *  producer's alert kind lands on one of the first four. */
const EVENTS = Object.freeze([
  { id: 'sub', label: 'Subscriptions', description: 'A new or renewed subscription or membership on a platform or the site, and a Patreon pledge.' },
  { id: 'gift', label: 'Gift subscriptions', description: 'Gifted subscriptions and memberships.' },
  { id: 'tip', label: 'Tips', description: 'Tips on the site, Super Chats and Super Stickers, Ko-fi and Streamlabs donations.' },
  { id: 'cheer', label: 'Cheers', description: 'Twitch Bits and Kick Kicks.' },
  { id: 'stream.start', label: 'Stream started', description: 'The site saw the stream go live.' },
  { id: 'stream.end', label: 'Stream ended', description: 'The stream ended.' },
  { id: 'timer.low', label: 'Timer running low', description: 'The running stream timer entered its low window (the timer\'s low effects on).' },
  { id: 'timer.recovered', label: 'Timer out of the low window', description: 'Time was added, or the timer was paused, before it ran out.' },
  { id: 'timer.zero', label: 'Timer ran out', description: 'A running timer reached zero.' },
]);
const EVENT_IDS = new Set(EVENTS.map((e) => e.id));

// An alert's platform event type → the event it is sent as. Anything else is a tip: an unknown
// paid kind is most likely one, and its money fields say what it counted for.
const GIFT_KINDS = new Set(['giftsub', 'giftbomb', 'membership-gift', 'gift']);
const CHEER_KINDS = new Set(['bits', 'kicks']);
const SUB_KINDS = new Set(['sub', 'resub', 'prime-upgrade', 'gift-paid-upgrade', 'pay-it-forward', 'membership',
  'membership-new', 'membership-milestone', 'membership-upgrade', 'pledge-create']);
// Named so webhook-out.test.js can hold every producer's kind to a deliberate choice.
const TIP_KINDS = new Set(['donation', 'superchat', 'supersticker', 'shop-order', 'commission']);
function alertEventFor(eventType) {
  const e = String(eventType || '').toLowerCase();
  if (GIFT_KINDS.has(e)) return 'gift';
  if (CHEER_KINDS.has(e)) return 'cheer';
  if (SUB_KINDS.has(e)) return 'sub';
  return 'tip';
}

const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, 40 * 60_000]; // after tries 1..4: +1, +6, +21, +61 min
const MAX_TRIES = RETRY_MS.length + 1;
const MAX_PENDING = 200;
const LOG_KEEP = 50;
const MAX_BODY = 16_384;
const MAX_MESSAGE = 500;
const TIMEOUT_MS = 10_000;
const MAX_ENDPOINTS = 20;

/** A new signing secret: 30 random bytes. */
const newSecret = () => `bbwh_${crypto.randomBytes(30).toString('base64url')}`;
/** The authenticated data binding a stored secret to its row. */
const secretAad = (id) => `webhook-endpoint:${id}`;

/** The X-BlackBranch-Signature value for a body sent at `t` (unix seconds). */
function signature(secret, t, body) {
  return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/** An endpoint address's SHAPE → { ok, url, host, port } or { ok: false, error }. No lookup. */
function checkUrlShape(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return { ok: false, error: 'an address is needed' };
  if (s.length > 500) return { ok: false, error: 'the address is longer than 500 characters' };
  let u;
  try { u = new URL(s); } catch { return { ok: false, error: 'that is not a web address' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'only https:// addresses: the body carries your alerts and the signature, so it travels encrypted' };
  if (u.username || u.password) return { ok: false, error: 'an address with a user name or password in it is refused; put a secret in the path or check the signature instead' };
  if (u.hash) return { ok: false, error: 'an address with a #fragment is refused' };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, error: 'the address has no host' };
  return { ok: true, url: u.toString(), host, port: u.port ? Number(u.port) : 443 };
}

/** Resolve a host and judge every answer by the shared rule → { ok, address, family } or { ok: false, error }. */
async function resolveChecked(host, { lookup, subnet }) {
  const what = 'webhook endpoints';
  const named = ADDRESS_RULE.nameProblem(host);
  if (named) return { ok: false, error: named };
  const fam = ADDRESS_RULE.ipFamily(host);
  if (fam) {
    const p = ADDRESS_RULE.addressProblem(host, subnet, what);
    return p ? { ok: false, error: p } : { ok: true, address: ADDRESS_RULE.normalizeAddress(host).address, family: ADDRESS_RULE.ipFamily(ADDRESS_RULE.normalizeAddress(host).address) };
  }
  let answers = [];
  try { answers = (await lookup(host)).map((r) => r.address); } catch { answers = []; }
  const j = ADDRESS_RULE.judgeAnswers(host, answers, subnet, what);
  return j.ok ? { ok: true, address: j.address, family: ADDRESS_RULE.ipFamily(j.address) } : { ok: false, error: j.error };
}

// c-ares, not getaddrinfo: a receiver whose DNS hangs must not hold one of libuv's four threadpool
// threads (the pool's connects and file reads share them). Bounded: 2 tries of 2.5 s. Names only
// in /etc/hosts are not read — give such a server a DNS name or its address.
const resolver = new dns.promises.Resolver({ timeout: 2500, tries: 2 });
async function defaultLookup(host) {
  const [a, aaaa] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  return [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])].map((address) => ({ address }));
}

/** The real POST: to the CHECKED address, with the name kept for TLS (SNI + the certificate check)
 *  and the Host header. → { ok, code, error }. Never throws, never follows a redirect. */
function httpsTransport({ url, address, family, headers, body, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const name = u.hostname.replace(/^\[|\]$/g, '');
    const isLiteral = ADDRESS_RULE.ipFamily(name) !== 0;
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const req = https.request({
      host: address, family, port: u.port ? Number(u.port) : 443, path: `${u.pathname}${u.search}`, method: 'POST',
      servername: isLiteral ? undefined : name,
      headers: { ...headers, Host: u.host, 'Content-Length': Buffer.byteLength(body) },
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      const code = res.statusCode || 0;
      finish(code >= 200 && code < 300 ? { ok: true, code } : { ok: false, code, error: code >= 300 && code < 400 ? 'redirected (not followed)' : `answered ${code}` });
    });
    req.on('timeout', () => { req.destroy(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)); });
    req.on('error', (e) => finish({ ok: false, code: null, error: String((e && e.message) || 'connection failed').slice(0, 200) }));
    req.end(body);
  });
}

/** The JSON body of one event, bounded: an over-long body loses the message first. null = too big. */
function encodeEvent(event) {
  let body = JSON.stringify(event);
  if (Buffer.byteLength(body) <= MAX_BODY) return body;
  if (event.data && typeof event.data.message === 'string') {
    body = JSON.stringify({ ...event, data: { ...event.data, message: '', messageTruncated: true } });
    if (Buffer.byteLength(body) <= MAX_BODY) return body;
  }
  return null;
}

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/**
 * The data of an alert event: what happened, who (by the name the alert showed and a public id —
 * never a canonical id), and the money fields as the ledger has them. There is no single "amount":
 * takeHomeUsd is the ledger's take-home, admittedUsd what moved the bar (net of held refunds), and
 * the platform's own units ride beside them under their own names.
 */
function alertData(a) {
  const platform = String(a.platform || 'unknown');
  const name = a.username || 'Anonymous';
  const named = name !== 'Anonymous' && !isNativePlatform(platform);
  const input = a.input || {};
  return {
    platform,
    kind: String(a.eventType || ''),
    from: { name, publicId: named && a.canonicalId ? publicIdFor(a.canonicalId, platform) : null },
    recipient: str(a.recipient, 100),
    label: str(a.label, 200),
    message: typeof a.message === 'string' ? a.message.slice(0, MAX_MESSAGE) : '',
    money: {
      takeHomeUsd: num(a.takeHome) ?? 0,
      admittedUsd: num(a.admittedUsd) ?? 0,
      shown: str(a.amount, 40),
      tier: str(input.tier, 40),
      months: num(input.months),
      count: num(input.count),
      bits: num(input.bits),
      kicks: num(input.kicks),
      cents: num(input.cents),
      amount: typeof input.amount === 'number' ? input.amount : null,
      currency: str(input.currency, 8),
    },
    timer: { addedSeconds: num(a.addedSeconds) ?? 0, marathonEnded: !!a.marathonEnded },
  };
}

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {Buffer|null} [o.masterKey]  INSTANCE_MASTER_KEY — the stored secrets' key; null = none set
 * @param {string} [o.subnet]        the bundle's own network (BB_SUBNET), refused like loopback
 * @param {(host: string) => Promise<{address: string}[]>} [o.lookup]
 * @param {typeof httpsTransport} [o.transport]
 * @param {() => number} [o.now]
 * @param {(fn: () => void, ms: number) => any} [o.setTimer]
 * @param {(t: any) => void} [o.clearTimer]
 */
function createWebhookOut({ pool, masterKey = readMasterKey(process.env).key, subnet = process.env.BB_SUBNET || '',
  lookup = defaultLookup, transport = httpsTransport, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  log = console, uuid = () => crypto.randomUUID(), recordDelivery = () => Promise.resolve() } = {}) {
  let running = false;
  /** id → { row, pending, dropped, inserts: Promise, busy, woken, timer, warnedAt } */
  const endpoints = new Map();
  const inflight = new Set();
  const track = (p) => { inflight.add(p); p.finally(() => inflight.delete(p)); return p; };
  const iso = () => new Date(now()).toISOString();

  function stateFor(row) {
    const prev = endpoints.get(String(row.id));
    const s = prev || { pending: 0, dropped: 0, inserts: Promise.resolve(), busy: false, woken: false, timer: null, warnedAt: 0 };
    s.row = { ...row, id: String(row.id), events: Array.isArray(row.events) ? row.events : [] };
    endpoints.set(s.row.id, s);
    return s;
  }

  async function reload() {
    const { rows } = await pool.query(
      `SELECT e.id, e.name, e.url, e.enabled, e.events, e.secret_ct, e.failing_since, e.created_at,
              (SELECT count(*)::int FROM stream.webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending
         FROM stream.webhook_endpoints e ORDER BY e.id`);
    const seen = new Set();
    for (const r of rows) { const s = stateFor(r); s.pending = r.pending; seen.add(s.row.id); }
    for (const [id, s] of endpoints) if (!seen.has(id)) { if (s.timer) clearTimer(s.timer); endpoints.delete(id); }
    return rows;
  }

  // ── emit ─────────────────────────────────────────────────────────────────────────────────
  /** Queue one event for every switched-on endpoint that takes it. Synchronous, never throws. */
  function emit(type, data, { only = null } = {}) {
    try {
      if (!running) return 0;
      const event = { id: uuid(), type, time: iso(), data: data || {} };
      let n = 0;
      for (const s of endpoints.values()) {
        if (only != null ? s.row.id !== String(only) : !(s.row.enabled && s.row.events.includes(type))) continue;
        if (s.pending >= MAX_PENDING) {
          s.dropped++;
          if (now() - s.warnedAt > 60_000) {
            s.warnedAt = now();
            log.warn(`[webhooks] endpoint ${s.row.id}: ${MAX_PENDING} deliveries waiting — new events are dropped until it catches up (${s.dropped} so far)`);
          }
          continue;
        }
        const body = encodeEvent(event);
        if (body == null) { log.warn(`[webhooks] ${type}: body over ${MAX_BODY} bytes — not sent`); return n; }
        s.pending++;
        n++;
        const deliveryId = uuid();
        s.inserts = s.inserts.then(() => track(pool.query(
          `INSERT INTO stream.webhook_deliveries (id, endpoint_id, event, body, status, next_at, created_at)
           VALUES ($1, $2, $3, $4, 'pending', $5, $5)`, [deliveryId, s.row.id, type, body, new Date(now())]))
          .then(() => { pump(s.row.id); })
          .catch((e) => { s.pending = Math.max(0, s.pending - 1); log.warn(`[webhooks] queue ${s.row.id}: ${e && e.message}`); }));
      }
      return n;
    } catch (e) {
      log.warn(`[webhooks] emit ${type}: ${e && e.message}`);
      return 0;
    }
  }

  /** An alert, as alert.js's fan-out hands it over (after the ledger, the bar and the timer). */
  function alert(a) {
    if (!running) return;
    try { emit(alertEventFor(a.eventType), alertData(a)); } catch (e) { log.warn(`[webhooks] alert: ${e && e.message}`); }
  }

  // ── delivery ─────────────────────────────────────────────────────────────────────────────
  async function attempt(row, delivery) {
    let secret;
    try { secret = masterKey ? decryptSecret(secretAad(row.id), row.secret_ct, masterKey) : null; } catch { secret = null; }
    if (!secret) return { ok: false, code: null, error: 'the signing secret does not decrypt (INSTANCE_MASTER_KEY missing or changed): make a new secret' };
    const shape = checkUrlShape(row.url);
    if (!shape.ok) return { ok: false, code: null, error: shape.error };
    const where = await resolveChecked(shape.host, { lookup, subnet });
    if (!where.ok) return { ok: false, code: null, error: where.error.slice(0, 300) };
    const t = Math.floor(now() / 1000);
    try {
      return await transport({
        url: shape.url, address: where.address, family: where.family, body: delivery.body,
        headers: {
          'Content-Type': 'application/json', 'User-Agent': 'BlackBranch-Webhooks/1',
          'X-BlackBranch-Signature': signature(secret, t, delivery.body),
          'X-BlackBranch-Event': delivery.event, 'X-BlackBranch-Delivery': delivery.id,
        },
      });
    } catch (e) {
      return { ok: false, code: null, error: String((e && e.message) || 'failed').slice(0, 200) };
    }
  }

  /** Work one endpoint's due deliveries, oldest first, one at a time; then wait for the next one due. */
  function pump(id) {
    const s = endpoints.get(String(id));
    if (!s || !running) return Promise.resolve();
    // A wake-up while busy is kept, not dropped: the running pass may already have read "nothing
    // due" before this row landed, and would otherwise leave it to the fallback timer.
    if (s.busy) { s.woken = true; return Promise.resolve(); }
    s.busy = true;
    return track(work(s));
  }
  async function work(s) {
    if (s.timer) { clearTimer(s.timer); s.timer = null; }
    try {
      for (;;) {
        if (!running || !s.row.enabled) break;
        s.woken = false;
        const { rows } = await track(pool.query(
          `SELECT id, event, body, tries FROM stream.webhook_deliveries
            WHERE endpoint_id = $1 AND status = 'pending' AND next_at <= $2 ORDER BY next_at, created_at LIMIT 1`,
          [s.row.id, new Date(now())]));
        const d = rows[0];
        if (!d) { if (s.woken) continue; break; }
        const r = await attempt(s.row, d);
        const tries = Number(d.tries) + 1;
        const at = new Date(now());
        // Every attempt is one result of the path webhook/<id> (deliveries.js): two failed in a row alarm.
        void recordDelivery(`webhook/${s.row.id}`, r.ok ? 'ok' : 'unexplained',
          r.ok ? {} : { code: r.code != null ? `http_${r.code}` : 'no_answer', error: r.error || null });
        if (r.ok) {
          await track(pool.query(`UPDATE stream.webhook_deliveries SET status = 'delivered', tries = $2, last_code = $3, last_error = NULL, next_at = NULL, done_at = $4 WHERE id = $1`,
            [d.id, tries, r.code, at]));
          await track(pool.query('UPDATE stream.webhook_endpoints SET failing_since = NULL WHERE id = $1', [s.row.id]));
          s.row.failing_since = null;
        } else {
          const last = tries >= MAX_TRIES;
          const wasFailing = !!s.row.failing_since;
          await track(pool.query(
            `UPDATE stream.webhook_deliveries SET status = $2, tries = $3, last_code = $4, last_error = $5, next_at = $6, done_at = $7 WHERE id = $1`,
            [d.id, last ? 'failed' : 'pending', tries, r.code ?? null, r.error || null,
              last ? null : new Date(at.getTime() + RETRY_MS[tries - 1]), last ? at : null]));
          await track(pool.query('UPDATE stream.webhook_endpoints SET failing_since = COALESCE(failing_since, $2) WHERE id = $1', [s.row.id, at]));
          if (!s.row.failing_since) s.row.failing_since = at;
          // One line when an endpoint starts failing, not one per event: a down receiver must not flood the journal.
          if (!wasFailing) log.warn(`[webhooks] endpoint ${s.row.id} started failing (${d.event}): ${r.error || r.code}`);
          if (last) log.warn(`[webhooks] endpoint ${s.row.id} ${d.event}: gave up after ${MAX_TRIES} tries`);
          if (!last) continue;
        }
        s.pending = Math.max(0, s.pending - 1);
        await prune(s.row.id);
      }
    } catch (e) {
      // After stop() the pool may be gone under a request that outlived the drain's wait: that row
      // stays pending and is sent after the restart, so it is not worth a line.
      if (running) log.warn(`[webhooks] endpoint ${s.row.id}: ${e && e.message}`);
    } finally {
      s.busy = false;
    }
    if (running) await armTimer(s);
  }

  /** Wake for this endpoint's next due delivery. */
  async function armTimer(s) {
    try {
      const { rows } = await track(pool.query(
        `SELECT min(next_at) AS at FROM stream.webhook_deliveries WHERE endpoint_id = $1 AND status = 'pending'`, [s.row.id]));
      const at = rows[0] && rows[0].at ? new Date(rows[0].at).getTime() : null;
      if (at == null || !running || !s.row.enabled) return;
      if (s.timer) clearTimer(s.timer);
      s.timer = setTimer(() => { s.timer = null; pump(s.row.id); }, Math.max(0, at - now()));
      if (s.timer && s.timer.unref) s.timer.unref();
    } catch (e) { log.warn(`[webhooks] endpoint ${s.row.id} timer: ${e && e.message}`); }
  }

  /** Keep the newest LOG_KEEP finished deliveries of one endpoint. Pending rows are the queue, never pruned. */
  function prune(id) {
    return track(pool.query(
      `DELETE FROM stream.webhook_deliveries WHERE endpoint_id = $1 AND status <> 'pending' AND id NOT IN (
         SELECT id FROM stream.webhook_deliveries WHERE endpoint_id = $1 AND status <> 'pending' ORDER BY created_at DESC, id LIMIT $2)`,
      [id, LOG_KEEP]));
  }

  // ── lifecycle ────────────────────────────────────────────────────────────────────────────
  /** The module starter: read the endpoints, then resume every queue (a restart's pending rows). */
  async function start() {
    if (running) return;
    running = true;
    try {
      await reload();
      for (const id of endpoints.keys()) pump(id);
      log.log(`[webhooks] on: ${endpoints.size} endpoint(s), ${[...endpoints.values()].filter((s) => s.row.enabled).length} switched on`);
    } catch (e) { log.warn(`[webhooks] start: ${e && e.message}`); }
  }

  /** Stop sending (shutdown): nothing new starts; what is running finishes (bounded). A request cut
   *  off here stays pending and is sent again after the restart. */
  async function stop(ms = 5000) {
    running = false;
    for (const s of endpoints.values()) if (s.timer) { clearTimer(s.timer); s.timer = null; }
    let t;
    await Promise.race([Promise.allSettled([...inflight]), new Promise((r) => { t = setTimeout(r, ms); })]);
    clearTimeout(t);
  }

  // ── the Admin page's routes ──────────────────────────────────────────────────────────────
  function view(r, extra = {}) {
    const s = endpoints.get(String(r.id));
    return {
      id: String(r.id), name: r.name, url: r.url, enabled: !!r.enabled, events: Array.isArray(r.events) ? r.events : [],
      failingSince: r.failing_since ? new Date(r.failing_since).toISOString() : null,
      lastDeliveredAt: r.last_delivered_at ? new Date(r.last_delivered_at).toISOString() : null,
      pending: s ? s.pending : 0, dropped: s ? s.dropped : 0, ...extra,
    };
  }

  async function list() {
    const { rows } = await pool.query(
      `SELECT e.*, (SELECT max(done_at) FROM stream.webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'delivered') AS last_delivered_at
         FROM stream.webhook_endpoints e ORDER BY e.id`);
    return rows;
  }

  function cleanName(v) {
    const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    return s && s.length <= 40 ? s : null;
  }
  function cleanEvents(v) {
    if (!Array.isArray(v)) return null;
    const out = [...new Set(v.filter((x) => typeof x === 'string'))];
    return out.every((x) => EVENT_IDS.has(x)) ? out : null;
  }
  /** Shape + where it resolves now, for a save. */
  async function checkAddress(raw) {
    const shape = checkUrlShape(raw);
    if (!shape.ok) return shape;
    const where = await resolveChecked(shape.host, { lookup, subnet });
    return where.ok ? shape : { ok: false, error: where.error };
  }

  function registerRoutes(app, { requireSecret, wrap }) {
    app.get('/webhooks', requireSecret, wrap(async (_req, res) => {
      res.json({ events: EVENTS, endpoints: (await list()).map((r) => view(r)) });
    }));

    app.post('/webhooks', requireSecret, wrap(async (req, res) => {
      const b = req.body || {};
      if (!masterKey) return res.status(409).json({ error: 'this server has no INSTANCE_MASTER_KEY to keep the signing secret with' });
      const name = cleanName(b.name);
      if (!name) return res.status(400).json({ error: 'a name of 1 to 40 characters is needed' });
      const events = cleanEvents(b.events ?? []);
      if (!events) return res.status(400).json({ error: 'unknown event in the list' });
      const addr = await checkAddress(b.url);
      if (!addr.ok) return res.status(400).json({ error: addr.error });
      const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM stream.webhook_endpoints');
      if (n >= MAX_ENDPOINTS) return res.status(409).json({ error: `at most ${MAX_ENDPOINTS} endpoints` });
      // The id first, so the secret's ciphertext is bound to it in the same INSERT.
      const { rows: [{ id: newId }] } = await pool.query(`SELECT nextval(pg_get_serial_sequence('stream.webhook_endpoints', 'id'))::text AS id`);
      const secret = newSecret();
      const { rows: [row] } = await pool.query(
        `INSERT INTO stream.webhook_endpoints (id, name, url, enabled, events, secret_ct, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [newId, name, addr.url, b.enabled !== false, events, encryptSecret(secretAad(newId), secret, masterKey),
          typeof b.updatedBy === 'string' ? b.updatedBy.slice(0, 200) : null]);
      await reload();
      res.json({ endpoint: view(row), secret });
    }));

    app.post('/webhooks/:id', requireSecret, wrap(async (req, res) => {
      const id = /^\d{1,18}$/.test(String(req.params.id)) ? String(req.params.id) : null;
      const b = req.body || {};
      const { rows: [row] } = id ? await pool.query('SELECT * FROM stream.webhook_endpoints WHERE id = $1', [id]) : { rows: [] };
      if (!row) return res.status(404).json({ error: 'no such endpoint' });
      if (b.action === 'rotate') {
        if (!masterKey) return res.status(409).json({ error: 'this server has no INSTANCE_MASTER_KEY to keep the signing secret with' });
        const secret = newSecret();
        const { rows: [r] } = await pool.query(
          'UPDATE stream.webhook_endpoints SET secret_ct = $2, updated_at = now() WHERE id = $1 RETURNING *',
          [id, encryptSecret(secretAad(id), secret, masterKey)]);
        await reload();
        return res.json({ endpoint: view(r), secret });
      }
      if (b.action === 'test') {
        if (!row.enabled) return res.status(409).json({ error: 'switch the endpoint on first' });
        const n = emit('test', { message: 'A test from your site\'s webhook output.' }, { only: id });
        return n ? res.json({ ok: true }) : res.status(409).json({ error: 'its queue is full; wait for it to catch up' });
      }
      if (b.action === 'remove') {
        await pool.query('DELETE FROM stream.webhook_endpoints WHERE id = $1', [id]);
        await reload();
        return res.json({ ok: true });
      }
      if (b.action !== 'update') return res.status(400).json({ error: 'unknown action' });
      const name = b.name === undefined ? row.name : cleanName(b.name);
      if (!name) return res.status(400).json({ error: 'a name of 1 to 40 characters is needed' });
      const events = b.events === undefined ? row.events : cleanEvents(b.events);
      if (!events) return res.status(400).json({ error: 'unknown event in the list' });
      let url = row.url;
      if (b.url !== undefined && b.url !== row.url) {
        const addr = await checkAddress(b.url);
        if (!addr.ok) return res.status(400).json({ error: addr.error });
        url = addr.url;
      }
      const enabled = b.enabled === undefined ? row.enabled : b.enabled === true;
      const { rows: [r] } = await pool.query(
        `UPDATE stream.webhook_endpoints SET name = $2, url = $3, enabled = $4, events = $5,
                failing_since = CASE WHEN $4 AND url = $3 THEN failing_since ELSE NULL END, updated_at = now()
          WHERE id = $1 RETURNING *`, [id, name, url, enabled, events]);
      // Switched off: what waits is dropped, so switching on again never floods stale alerts.
      if (!enabled && row.enabled) {
        await pool.query(`UPDATE stream.webhook_deliveries SET status = 'dropped', last_error = 'the endpoint was switched off', next_at = NULL, done_at = now()
                           WHERE endpoint_id = $1 AND status = 'pending'`, [id]);
      }
      await reload();
      if (enabled) pump(id);
      return res.json({ endpoint: view(r) });
    }));

    app.get('/webhooks/:id/log', requireSecret, wrap(async (req, res) => {
      const id = /^\d{1,18}$/.test(String(req.params.id)) ? String(req.params.id) : null;
      if (!id) return res.status(404).json({ error: 'no such endpoint' });
      const { rows } = await pool.query(
        `SELECT id, event, status, tries, last_code, last_error, next_at, created_at, done_at FROM stream.webhook_deliveries
          WHERE endpoint_id = $1 ORDER BY created_at DESC, id LIMIT $2`, [id, LOG_KEEP]);
      res.json({ deliveries: rows.map((d) => ({
        id: d.id, event: d.event, status: d.status, tries: d.tries, code: d.last_code, error: d.last_error,
        at: new Date(d.created_at).toISOString(), doneAt: d.done_at ? new Date(d.done_at).toISOString() : null,
        nextAt: d.next_at ? new Date(d.next_at).toISOString() : null,
      })) });
    }));
  }

  /** Tests: resolves once nothing is queued or in flight. */
  async function idle() {
    for (;;) {
      await Promise.allSettled([...inflight, ...[...endpoints.values()].map((s) => s.inserts)]);
      await new Promise((r) => setImmediate(r));
      if (!inflight.size && ![...endpoints.values()].some((s) => s.busy)) return;
    }
  }

  return { emit, alert, start, stop, registerRoutes, running: () => running, __test: { idle, endpoints } };
}

module.exports = {
  createWebhookOut, EVENTS, alertEventFor, ALERT_KINDS: { gift: GIFT_KINDS, cheer: CHEER_KINDS, sub: SUB_KINDS, tip: TIP_KINDS }, signature, checkUrlShape, resolveChecked, encodeEvent,
  RETRY_MS, MAX_TRIES, MAX_PENDING, LOG_KEEP, MAX_BODY,
};
