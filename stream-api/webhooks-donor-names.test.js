// webhooks.js: which donor name is public, and that none reaches the journal.
// Run: node --test webhooks-donor-names.test.js
//
// Patreon: the member's `full_name` is the name on their account — often a
// legal name — so it is never shown on stream, spoken, carded or written to
// the ledger. Only a name the patron chose for public display (the included
// user's `vanity`) may be shown; otherwise "A patron".
//
// Logs: the Ko-fi, Patreon and Streamlabs log lines print no donor name to
// journald, which is kept and read far from the people who gave. They log
// the transaction / member / donation id and the amount only — on success and
// on failure.

'use strict';
process.env.KOFI_VERIFICATION_TOKEN = 'kofi-test-token';
process.env.PATREON_WEBHOOK_SECRET = 'patreon-test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { registerPaymentWebhooks, createStreamlabsHandler } = require('./webhooks.js');

const SECRET_NAME = 'Casey Q. Legalname';

// The pledge record patreon-pledges.js reads and writes (its SQL runs for real in
// patreon-pledges.db.test.js): every pledge here was seen beginning and is not credited yet.
const pledgePool = { query: async (sql, params = []) => (/FROM stream\.support_events/.test(sql) ? { rows: [] }
  : /^\s*SELECT/.test(sql) ? { rows: [{ credited_charge_date: null, credited_cents: null, credited_event_id: null }] }
  : /RETURNING credited_cents/.test(sql) ? { rows: [{ credited_cents: params[3], credited_event_id: params[4] }], rowCount: 1 } : { rows: [], rowCount: 1 }) };
// A charge Patreon reports paid: what it paid is currently_entitled_amount_cents.
const PAID = { last_charge_status: 'Paid', last_charge_date: '2026-11-01T10:05:00.000+00:00', pledge_relationship_start: '2026-11-01T10:00:00.000+00:00', currently_entitled_amount_cents: 500 };

function captureLogs() {
  const lines = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(saved)) console[k] = (...a) => lines.push(a.map(String).join(' '));
  return { lines, restore: () => Object.assign(console, saved) };
}

function routes(dispatch) {
  const r = {};
  registerPaymentWebhooks({ app: { post: (p, h) => { r[p] = h; } }, wrap: (fn) => fn, alert: { dispatch }, pool: pledgePool, reverse: async () => ({ status: 200, body: {} }) });
  return r;
}
const fakeRes = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } });

function patreonReq(body) {
  const raw = Buffer.from(JSON.stringify(body));
  const sig = crypto.createHmac('md5', 'patreon-test-secret').update(raw).digest('hex');
  const headers = { 'X-Patreon-Signature': sig, 'X-Patreon-Event': 'members:pledge:create' };
  return { body, rawBody: raw, get: (h) => headers[h] };
}

const pledge = (included = []) => ({
  data: { id: 'member-1', type: 'member', attributes: { full_name: SECRET_NAME, will_pay_amount_cents: 500, currency: 'USD', ...PAID } },
  included,
});

test('Patreon never shows full_name; a public vanity name is used when the payload has one', async () => {
  const got = [];
  const r = routes(async (x) => { got.push(x); });
  const cap = captureLogs();
  try {
    await r['/webhook/patreon'](patreonReq(pledge()), fakeRes());
    await r['/webhook/patreon'](patreonReq(pledge([{ type: 'user', id: 'u1', attributes: { full_name: SECRET_NAME, vanity: 'gadgetfan' } }])), fakeRes());
  } finally { cap.restore(); }
  assert.deepEqual(got.map((d) => d.username), ['A patron', 'gadgetfan'],
    'a patron\'s account name (often a legal name) was used as their public name');
  assert.equal(got[0].cents, 500, 'the money must still be credited');
});

test('no donor name reaches a log line — Ko-fi, Patreon, Streamlabs, success and failure', async () => {
  const cap = captureLogs();
  try {
    const ok = routes(async () => {});
    const boom = routes(async () => { throw new Error('dispatch broke'); });
    const kofi = (tx) => ({ body: { data: JSON.stringify({ verification_token: 'kofi-test-token', kofi_transaction_id: tx,
      from_name: SECRET_NAME, amount: '5', currency: 'USD', type: 'Donation' }) } });
    await ok['/webhook/kofi'](kofi('tx-a'), fakeRes());
    await boom['/webhook/kofi'](kofi('tx-b'), fakeRes());
    await ok['/webhook/patreon'](patreonReq(pledge()), fakeRes());
    await boom['/webhook/patreon'](patreonReq({ ...pledge(), x: 1 }), fakeRes());
    const sl = createStreamlabsHandler({ alert: { dispatch: async () => {} } });
    sl({ type: 'donation', message: [{ _id: 'sl-1', name: SECRET_NAME, amount: '5', currency: 'USD' }] });
    await new Promise((r) => setImmediate(r));
  } finally { cap.restore(); }
  // Vacuity anchor: the handlers did log — the assertion below is about WHAT.
  assert.ok(cap.lines.some((l) => l.includes('tx-a')) && cap.lines.some((l) => /FAILED/.test(l)) &&
    cap.lines.some((l) => l.includes('sl-1')) && cap.lines.some((l) => l.includes(require('./patreon-pledges').journalMember('member-1'))),
    `expected success and failure lines naming the ids (a Patreon member by its tag), got: ${JSON.stringify(cap.lines)}`);
  for (const l of cap.lines) assert.ok(!l.includes('Legalname'), `a donor name reached the journal: ${l}`);
  // A Patreon member is named by its tag only (patreon-pledges.js journalMember): the journal outlives an erase.
  for (const l of cap.lines) assert.ok(!l.includes('member-1'), `a Patreon member id reached the journal: ${l}`);
});

// ── How a LINKED patron is named (task 91, the lead's rule of 2026-11-19) ─────
// Precedent: a linked Twitch sub, YouTube member or Kick sub is named on stream by the name they use
// on the platform that paid (stream-ingest/lib/alerts.js builds every alert's `username` from the
// platform event; neither POST /alert nor alert.js looks the site account up). The one standing
// per-person setting near this, "show my linked accounts" (site.users.show_links), governs the
// credit line and profiles (sponsors.js, profiles.js), never an alert. So Patreon does what the
// others do: the Patreon username the patron chose, else "A patron" — linked or not. A site name
// here would tell the room "this member pays on Patreon", which the person never chose.
const { DELETION_IN_FLIGHT_SQL } = require('./account-erase.js');
function linkedPool() {
  const pool = {
    // A Patreon user's deliveries take its membership lock on a client of their own (membership-lock.js).
    connect: async () => ({ query: (sql, params) => pool.query(sql, params), on() {}, off() {}, release() {} }),
    query: async (sql, params = []) => {
      // Every question about the Patreon user's site account answers: linked, to "casey".
      // A deletion in progress: nobody's (DELETION_IN_FLIGHT_SQL).
      if (sql === DELETION_IN_FLIGHT_SQL) return { rows: [], rowCount: 0 };
      if (/site\.subscription_accounts/.test(sql)) return { rows: [{ name: 'casey', matrix_id: '@casey:site.test', display_name: 'casey' }], rowCount: 1 };
      return pledgePool.query(sql, params);
    },
  };
  return pool;
}
const userPledge = (memberId, userId, vanity) => ({
  data: { id: memberId, type: 'member', attributes: { full_name: SECRET_NAME, email: 'casey@site.test', will_pay_amount_cents: 500, currency: 'USD', ...PAID },
    relationships: { user: { data: { id: userId, type: 'user' } } } },
  included: [{ type: 'user', id: userId, attributes: { full_name: SECRET_NAME, first_name: 'Casey', last_name: 'Legalname', ...(vanity ? { vanity } : {}) } }],
});
function linkedRoutes(alert) {
  const r = {};
  registerPaymentWebhooks({ app: { post: (p, h) => { r[p] = h; } }, wrap: (fn) => fn, alert, pool: linkedPool(), reverse: async () => ({ status: 200, body: {} }) });
  return r;
}

test('a linked patron is named like a linked Twitch, YouTube or Kick supporter: their Patreon username, else "A patron" — never a site name', async () => {
  const got = [];
  const r = linkedRoutes({ dispatch: async (x) => { got.push(x); } });
  const cap = captureLogs();
  try {
    await r['/webhook/patreon'](patreonReq(userPledge('m-a', '5551', 'gadgetfan')), fakeRes());
    await r['/webhook/patreon'](patreonReq(userPledge('m-b', '5552', null)), fakeRes());
  } finally { cap.restore(); }
  assert.deepEqual(got.map((d) => d.username), ['gadgetfan', 'A patron'],
    'a linked patron was named by their site account (or a patron with no public name got one)');
  assert.deepEqual(got.map((d) => [d.userId, d.cents]), [['5551', 500], ['5552', 500]], 'the money and who it is credited to');
});

test('full_name never reaches the alert, the chat card, the voice, the ledger or the journal (ADR 0027) — through the real alert path', async () => {
  const { createAlert } = require('./alert.js');
  const seen = [];
  const alert = createAlert({
    broadcast: (m) => seen.push(['frame', m]),
    bufferPush: (m) => seen.push(['buffer', m]),
    obs: { playSound: async () => {} },
    outputs: { alert: (m) => seen.push(['output', m]) },
    tts: { speak: (text) => seen.push(['tts', text]) },
    supportBar: { add: (...a) => { seen.push(['bar', a]); return { deltaSeconds: 1 }; } },
    persistCard: async (card) => { seen.push(['card', card]); return 7; },
    logSupport: async (row) => { seen.push(['ledger', row]); return { duplicate: false, canonicalId: 'c1' }; },
    logUnpriced: async (row) => { seen.push(['unpriced', row]); return { duplicate: false }; },
  });
  const r = linkedRoutes(alert);
  const cap = captureLogs();
  try {
    for (const [m, vanity] of [['m-c', 'gadgetfan'], ['m-d', null]]) await r['/webhook/patreon'](patreonReq(userPledge(m, '5553', vanity)), fakeRes());
    await new Promise((res) => setImmediate(res));
  } finally { cap.restore(); }
  // Vacuity anchor: the pledges went all the way through — a card, the ledger and the voice's turn.
  assert.ok(seen.some(([k]) => k === 'ledger') && seen.some(([k]) => k === 'frame'), `the alert path did not run: ${JSON.stringify(seen.map(([k]) => k))}`);
  for (const [k, v] of seen) {
    const s = JSON.stringify(v);
    assert.ok(!/Legalname|casey@site\.test/.test(s), `a real name or email reached ${k}: ${s}`);
  }
  for (const l of cap.lines) assert.ok(!/Legalname|casey@site\.test/.test(l), `a real name or email reached the journal: ${l}`);
});
