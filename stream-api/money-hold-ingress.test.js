// Every money ingress of stream-api while an update has the front door closed (task 79): Ko-fi,
// Patreon, the Streamlabs socket and POST /alert (stream-ingest's Twitch, Kick and YouTube readers).
// Each one, AFTER its own check of the sender:
//   • held: nothing dispatched (no ledger row, no alert, no bar), no database query at all, one line
//     on disk, and the sender answered ok only once that line is there;
//   • a line that cannot be written: answered 503 (Streamlabs: said loudly), nothing dispatched;
//   • replayed once the door opens: dispatched once, with exactly what a live delivery dispatches;
//   • replayed twice (a second process over the same files): not dispatched again.
// The ledger's own refusal while the door is closed (the choke point) is the last test. The same
// events through a real Postgres are money-hold.db.test.js.
'use strict';
process.env.KOFI_VERIFICATION_TOKEN = 'kofi-test-token';
process.env.PATREON_WEBHOOK_SECRET = 'patreon-test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerPaymentWebhooks, startStreamlabs, createStreamlabsHandler, createReplayGuard } = require('./webhooks.js');
const { createMoney } = require('./money');
const { createAlert } = require('./alert');
const { createMoneyHold } = require('./money-hold');
const { MONEY_JOURNAL: J } = require('./moneyJournal.generated');

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-ingress-'));
  const doorDir = path.join(root, 'door');
  const dir = path.join(root, 'money-journal', 'stream-api');
  fs.mkdirSync(doorDir, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  // The service's journal key (on a bundle: root-owned, read through the service's own group).
  const keyFile = path.join(root, 'money-key');
  fs.writeFileSync(keyFile, require('crypto').randomBytes(32).toString('hex'), { mode: 0o400 });
  fs.writeFileSync(path.join(doorDir, 'closed'), 'since=x\n');
  fs.writeFileSync(path.join(doorDir, 'journal'), 'reads=1\n');
  return {
    doorDir, dir, env: { BB_DOOR_DIR: doorDir, BB_MONEY_JOURNAL_DIR: dir, BB_MONEY_KEY_FILE: keyFile },
    open() { fs.rmSync(path.join(doorDir, 'closed'), { force: true }); },
    lines() { try { return J.parseLines(fs.readFileSync(path.join(dir, J.FILES.lines), 'utf8')).lines; } catch { return []; } },
    breakFolder() { fs.rmSync(dir, { recursive: true, force: true }); },
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}
const quietly = async (fn) => {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};
const noSleep = () => Promise.resolve();

/** A pool that fails the test if anything queries it (a held delivery writes nothing). */
function watchedPool(queries) {
  return { query: async (sql) => { queries.push(sql); return { rows: [], rowCount: 0 }; }, connect: async () => { queries.push('connect'); throw new Error('no'); } };
}

/** The webhooks with a hold (or none), a dispatch spy, and a response that records what was on disk
 *  at the moment it was answered. */
function webhookRig({ hold, s, dispatch, pool }) {
  const routes = {};
  registerPaymentWebhooks({ app: { post: (p, h) => { routes[p] = h; } }, wrap: (fn) => fn, alert: { dispatch }, pool, reverse: async () => ({ status: 200, body: {} }), hold });
  const res = () => ({
    statusCode: null, headers: {}, linesAtAnswer: null,
    status(c) { this.statusCode = c; return this; },
    set(k, v) { this.headers[k] = v; return this; },
    json(b) { if (this.statusCode == null) this.statusCode = 200; this.body = b; this.linesAtAnswer = s ? s.lines().length : null; return this; },
  });
  return {
    async kofi(data) {
      const r = res();
      await quietly(() => routes['/webhook/kofi']({ body: { data: JSON.stringify({ verification_token: 'kofi-test-token', ...data }) } }, r));
      return r;
    },
    async kofiBadToken(data) {
      const r = res();
      await quietly(() => routes['/webhook/kofi']({ body: { data: JSON.stringify({ verification_token: 'wrong', ...data }) } }, r));
      return r;
    },
    async patreon(body, { event = 'members:pledge:create', badSig = false } = {}) {
      const raw = Buffer.from(JSON.stringify(body));
      const sig = badSig ? 'nope' : crypto.createHmac('md5', 'patreon-test-secret').update(raw).digest('hex');
      const headers = { 'x-patreon-signature': sig, 'x-patreon-event': event };
      const r = res();
      await quietly(() => routes['/webhook/patreon']({ body, rawBody: raw, get: (h) => headers[h.toLowerCase()] }, r));
      return r;
    },
  };
}

function alertRig({ hold, s, dispatch }) {
  const routes = {};
  const money = createMoney({ alert: { dispatch }, hold });
  money.registerMoneyRoutes({ post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} },
    { requireInternal: (_q, _s, n) => n(), wrap: (fn) => fn });
  return async (body) => {
    const r = { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, set(k, v) { this.headers[k] = v; return this; },
      json(b) { this.body = b; this.linesAtAnswer = s ? s.lines().length : null; return this; } };
    await quietly(() => routes['/alert']({ body }, r));
    return r;
  };
}

// Ko-fi also sends the payer's e-mail, the shop items and a shipping address: never kept.
const KOFI = { kofi_transaction_id: 'tx-hold-1', message_id: 'm-1', from_name: 'casey', amount: '5.00', currency: 'USD', type: 'Donation', is_public: true, message: 'hi',
  email: 'payer@site.test', shipping: { full_name: 'Casey Example', street_address: '1 Road' }, shop_items: [{ direct_link_code: 'x' }] };
const PATREON = {
  data: { id: 'mem-1', type: 'member', attributes: { full_name: 'Casey Example', email: 'patron@site.test', note: 'a note', last_charge_status: 'Paid', last_charge_date: '2026-11-01T10:05:00.000+00:00', pledge_relationship_start: '2026-11-01T10:00:00.000+00:00', currently_entitled_amount_cents: 500, currency: 'USD' },
    relationships: { user: { data: { id: '123' } } } },
  included: [],
};
const ALERT = { platform: 'twitch', eventType: 'bits', bits: 100, username: 'casey', userId: '42', eventId: 'twitch:ev-1' };

test('Ko-fi while the door is closed: kept (without the verification token), answered ok only once on disk, nothing dispatched, no database query', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const queries = [];
    const h = webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool: watchedPool(queries) });
    const r = await h.kofi(KOFI);
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.body, { ok: true });
    assert.equal(r.linesAtAnswer, 1, 'answered before the line was on disk');
    assert.equal(calls.length, 0, 'dispatched while the door was closed');
    assert.deepEqual(queries, [], 'a held delivery touched the database');
    const [line] = s.lines();
    assert.equal(line.ingress, 'kofi');
    assert.equal(line.key, 'kofi:tx-hold-1');
    assert.equal(line.fields.data.verification_token, undefined, 'the secret was kept on disk');
    assert.deepEqual(Object.keys(line.fields.data).sort(), ['amount', 'currency', 'from_name', 'is_public', 'kofi_transaction_id', 'message', 'message_id', 'type'],
      'only what the normal path reads is kept — never the e-mail, the shop items, the shipping address');
    assert.equal(line.fields.data.amount, '5.00', 'the raw verified fields are kept as they came (no single amount field)');
    // A delivery with a wrong token is refused as always, and nothing is kept.
    assert.equal((await h.kofiBadToken(KOFI)).statusCode, 401);
    assert.equal(s.lines().length, 1);
  } finally { s.cleanup(); }
});

test('Ko-fi kept, then the door opens: dispatched ONCE with exactly what a live delivery dispatches; a second replay dispatches nothing', async () => {
  const s = scratch();
  try {
    // What a live delivery dispatches (no hold at all).
    const live = [];
    await webhookRig({ hold: undefined, dispatch: async (x) => { live.push(x); }, pool: watchedPool([]) }).kofi(KOFI);
    assert.equal(live.length, 1);
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const replayed = [];
    const h = webhookRig({ hold, s, dispatch: async (x) => { replayed.push(x); }, pool: watchedPool([]) });
    await h.kofi(KOFI);
    await h.kofi(KOFI); // Ko-fi retried before it saw our ok: one event, two lines
    s.open();
    await quietly(() => hold.pass());
    assert.deepEqual(replayed, live, 'the kept event took a different path than a live one');
    // A second process over the same files (a restart): nothing more.
    const again = createMoneyHold({ env: s.env, sleep: noSleep });
    const more = [];
    webhookRig({ hold: again, s, dispatch: async (x) => { more.push(x); }, pool: watchedPool([]) });
    await quietly(() => again.pass());
    assert.deepEqual(more, []);
  } finally { s.cleanup(); }
});

test('Ko-fi: a line that cannot be written while the door is closed answers 503 + Retry-After, dispatches nothing', async () => {
  const s = scratch();
  try {
    s.breakFolder();
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const r = await webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool: watchedPool([]) }).kofi(KOFI);
    assert.equal(r.statusCode, 503);
    assert.equal(r.headers['Retry-After'], '120');
    assert.equal(calls.length, 0);
  } finally { s.cleanup(); }
});

test('Patreon while the door is closed: the signed bytes kept, answered ok after the line, NO database query (not the inbox, not the pledge record); a bad signature is refused', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const queries = [];
    const h = webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool: watchedPool(queries) });
    const r = await h.patreon(PATREON);
    assert.equal(r.statusCode, 200);
    assert.equal(r.linesAtAnswer, 1);
    assert.equal(calls.length, 0);
    assert.deepEqual(queries, [], 'a held Patreon delivery wrote to the database');
    const [line] = s.lines();
    assert.equal(line.ingress, 'patreon');
    assert.equal(line.fields.event, 'members:pledge:create');
    const kept = JSON.stringify(line.fields);
    for (const personal of ['Casey Example', 'patron@site.test', 'a note']) assert.ok(!kept.includes(personal), `kept on disk: ${personal}`);
    assert.equal(line.fields.body.data.attributes.currently_entitled_amount_cents, 500);
    assert.match(line.fields.deliveryKey, /^patreon:[0-9a-f]{64}$/, "the inbox's dedup key, from the signed bytes as they came");
    assert.equal((await h.patreon(PATREON, { badSig: true })).statusCode, 401);
    assert.equal(s.lines().length, 1);
  } finally { s.cleanup(); }
});

test('Patreon kept, then the door opens: processed through the same per-user lock and pledge path; a patron whose lock is busy is tried again next pass', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const queries = [];
    let busy = true;
    // The pledge record answers as patreon-pledges.js expects (its SQL is real in its own db test,
    // and in money-hold.db.test.js); the per-user lock is a client that answers busy (55P03) once.
    const lockClient = () => ({
      on() {}, off() {}, release() {},
      query: async (sql) => {
        queries.push(sql);
        if (/pg_advisory_xact_lock/.test(sql) && busy) { busy = false; throw Object.assign(new Error('lock timeout'), { code: '55P03' }); }
        return { rows: [], rowCount: 0 };
      },
    });
    const pool = {
      query: async (sql, params = []) => {
        queries.push(sql);
        if (/FROM stream\.support_events/.test(sql)) return { rows: [] };
        if (/RETURNING credited_cents/.test(sql)) return { rows: [{ credited_cents: params[3], credited_event_id: params[4] }], rowCount: 1 };
        if (/^\s*SELECT/.test(sql)) return { rows: [{ credited_charge_date: null, credited_cents: null, credited_event_id: null }], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      connect: async () => lockClient(),
    };
    const h = webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool });
    await h.patreon(PATREON);
    assert.equal(queries.length, 0);
    s.open();
    await quietly(() => hold.pass());
    assert.ok(queries.some((q) => /pg_advisory_xact_lock/.test(q)), 'the replay took the patron\'s lock, as a live delivery does');
    assert.equal(fs.existsSync(path.join(s.dir, J.FILES.lines)), true, 'busy: the line waits');
    assert.equal(calls.length, 0);
    await quietly(() => hold.pass());
    assert.equal(calls.length, 1, 'the pledge, paid, is credited once through dispatch');
    assert.equal(calls[0].platform, 'patreon');
    assert.equal(calls[0].cents, 500);
    assert.equal(fs.existsSync(path.join(s.dir, J.FILES.lines)), false, 'applied and cleared');
  } finally { s.cleanup(); }
});

test('Streamlabs while the door is closed: each donation kept (its fields only), nothing dispatched; replayed once after, twice in the journal = once', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const alert = { dispatch: async (x) => { calls.push(x); } };
    // startStreamlabs registers the replay path (and connects to nothing: no token is set).
    const sl = await quietly(async () => startStreamlabs({ alert, hold }));
    const handler = createStreamlabsHandler({ alert, replay: createReplayGuard(), hold });
    const d = { _id: 'sl-1', name: 'casey', amount: '5', currency: 'USD', message: 'hi', email: 'never-kept@site.test' };
    await quietly(async () => {
      handler({ type: 'donation', message: [d] });
      handler({ type: 'donation', message: [d] }); // a reconnect's history replay
      await new Promise((x) => setTimeout(x, 10));
    });
    assert.equal(calls.length, 0);
    const lines = s.lines();
    assert.equal(lines.length, 2);
    assert.equal(lines[0].fields.donation.email, undefined, 'only the fields the normal path reads are kept');
    s.open();
    await quietly(() => hold.pass());
    assert.equal(calls.length, 1);
    // What a live donation dispatches.
    const live = [];
    const liveHandler = createStreamlabsHandler({ alert: { dispatch: async (x) => { live.push(x); } } });
    await quietly(async () => { liveHandler({ type: 'donation', message: [d] }); await new Promise((x) => setTimeout(x, 10)); });
    assert.deepEqual(calls, live);
    sl.stop();
  } finally { s.cleanup(); }
});

test('Streamlabs: a donation that cannot be kept while the door is closed is NOT dispatched (it would be erased by a rollback)', async () => {
  const s = scratch();
  try {
    s.breakFolder();
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const handler = createStreamlabsHandler({ alert: { dispatch: async (x) => { calls.push(x); } }, hold });
    await quietly(async () => { handler({ type: 'donation', message: [{ _id: 'sl-2', name: 'x', amount: '1', currency: 'USD' }] }); await new Promise((x) => setTimeout(x, 10)); });
    assert.equal(calls.length, 0);
  } finally { s.cleanup(); }
});

test('/alert while the door is closed: a valid event kept and answered { ok, held } after the line; an invalid envelope is still a 400; nothing dispatched', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const post = alertRig({ hold, s, dispatch: async (x) => { calls.push(x); } });
    const r = await post(ALERT);
    assert.deepEqual(r.body, { ok: true, held: true });
    assert.equal(r.linesAtAnswer, 1);
    assert.equal(calls.length, 0);
    const [line] = s.lines();
    assert.equal(line.key, 'alert:twitch:twitch:ev-1');
    assert.deepEqual(line.fields.body, ALERT);
    const bad = await post({ platform: 'twitch' });
    assert.equal(bad.statusCode, 400);
    assert.equal(s.lines().length, 1);
  } finally { s.cleanup(); }
});

test('/alert kept, then the door opens: dispatched once with the body as sent; a postAlert retry kept twice is one event; a restart replays nothing more', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const post = alertRig({ hold, s, dispatch: async (x) => { calls.push(x); } });
    await post(ALERT);
    await post(ALERT);
    s.open();
    await quietly(() => hold.pass());
    assert.deepEqual(calls, [ALERT]);
    const again = createMoneyHold({ env: s.env, sleep: noSleep });
    const more = [];
    alertRig({ hold: again, s, dispatch: async (x) => { more.push(x); } });
    await quietly(() => again.pass());
    assert.deepEqual(more, []);
  } finally { s.cleanup(); }
});

test('/alert: a line that cannot be written answers 503 + Retry-After (postAlert retries a 5xx), nothing dispatched', async () => {
  const s = scratch();
  try {
    s.breakFolder();
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    const r = await alertRig({ hold, s, dispatch: async (x) => { calls.push(x); } })(ALERT);
    assert.equal(r.statusCode, 503);
    assert.equal(r.headers['Retry-After'], '120');
    assert.equal(calls.length, 0);
  } finally { s.cleanup(); }
});

test('the door open: every ingress behaves as before the hold existed (dispatch, no line)', async () => {
  const s = scratch();
  try {
    s.open();
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const calls = [];
    await webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool: watchedPool([]) }).kofi(KOFI);
    await alertRig({ hold, s, dispatch: async (x) => { calls.push(x); } })(ALERT);
    assert.equal(calls.length, 2);
    assert.equal(s.lines().length, 0);
  } finally { s.cleanup(); }
});

test('the choke point: while the door is closed the ledger takes no write — fireStreamEffects refuses before the ledger, the bar, a frame or a sound', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const n = { ledger: 0, frames: 0, bar: 0 };
    const alert = createAlert({
      holding: hold.holding,
      broadcast: () => { n.frames++; }, bufferPush: () => {}, obs: null, tts: null, outputs: null,
      supportBar: { add: () => { n.bar++; return { deltaSeconds: 0 }; } },
      logSupport: async () => { n.ledger++; return { duplicate: false }; },
      logUnpriced: async () => ({ duplicate: false }),
    });
    await assert.rejects(alert.fireStreamEffects({ platform: 'native', eventType: 'donation', username: 'casey', takeHomeUSD: 4.5, eventId: 'donation:cs_1' }),
      (e) => e.code === 'LEDGER_WRITE_FAILED' && e.recorded === false);
    await assert.rejects(alert.dispatch({ platform: 'kofi', eventType: 'donation', username: 'casey', amount: 5, currency: 'USD', eventId: 'tx' }), (e) => e.code === 'LEDGER_WRITE_FAILED');
    assert.deepEqual(n, { ledger: 0, frames: 0, bar: 0 });
    s.open();
    await quietly(() => alert.fireStreamEffects({ platform: 'native', eventType: 'donation', username: 'casey', takeHomeUSD: 4.5, eventId: 'donation:cs_1' }));
    assert.equal(n.ledger, 1, 'positive control: with the door open the write goes through');
  } finally { s.cleanup(); }
});

// The review of task 79, should-fix 1: web's credit for a payment it already took (its keep check
// passed while the door was open), or a line its replay is applying, can reach /chat/event just after
// the door closed. It is KEPT (answered ok only on disk) and credited once after the door opens.
function chatEventRig(hold, n) {
  const alert = createAlert({
    holding: hold.holding, broadcast: () => {}, bufferPush: () => {}, obs: null, tts: null, outputs: null, supportBar: null,
    logSupport: async (x) => { n.ledger.push(x.eventId); return { duplicate: n.ledger.filter((e) => e === x.eventId).length > 1 }; },
    logUnpriced: async () => ({ duplicate: false }),
  });
  const routes = {};
  createMoney({ alert, hold, economics: require('./economics'), persistEventCard: async () => { n.cards++; return null; }, broadcast: () => {}, bufferPush: () => {} })
    .registerMoneyRoutes({ post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} }, { requireInternal: (_q, _s, nx) => nx(), wrap: (fn) => fn });
  return async (body) => {
    const r = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await quietly(() => routes['/chat/event']({ body }, r));
    return r;
  };
}
const TIP = { kind: 'donation', spendId: 'donation:cs_2', donor: 'casey', anonymous: false, amount: 500, currency: 'usd', message: '' };

test('/chat/event (a money kind) arriving while the door is closed: kept, answered ok ONLY on disk (web\'s delivery is then true), nothing credited; credited once when the door opens; a redelivery after adds nothing', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const n = { ledger: [], cards: 0 };
    const post = chatEventRig(hold, n);
    const r = await post(TIP);
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.body, { ok: true, held: true });
    assert.equal(s.lines().length, 1);
    assert.equal(s.lines()[0].ingress, 'chatevent');
    assert.equal(s.lines()[0].key, 'chatevent:donation:donation:cs_2');
    assert.deepEqual(n.ledger, [], 'credited while the door was closed');
    s.open();
    await quietly(() => hold.pass());
    assert.deepEqual(n.ledger, ['alert:native:donation:donation:cs_2'], 'credited once, under its spendId');
    assert.equal(n.cards, 1);
    // Web's own follow-up or a redelivery of the same spendId, now with the door open: the ledger says
    // it already holds it — no second row, no second card.
    const again = await post(TIP);
    assert.equal(again.statusCode, 200);
    assert.equal(n.cards, 1);
  } finally { s.cleanup(); }
});

test('/chat/event: a coin kind is never kept (visitors cannot reach it through the closed door); a line that cannot be written answers 503 ledger_unavailable, which web never refunds on', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const n = { ledger: [], cards: 0 };
    const post = chatEventRig(hold, n);
    await post({ kind: 'cheer', spendId: 'coin:1', username: 'casey', message: 'hi', coins: 10 });
    assert.equal(s.lines().length, 0);
    s.breakFolder();
    const r = await post(TIP);
    assert.deepEqual([r.statusCode, r.body.error], [503, 'ledger_unavailable']);
    assert.deepEqual(n.ledger, []);
  } finally { s.cleanup(); }
});

test('a replayed /chat/event line whose ledger is not there yet (5xx) is tried again, never marked applied', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const n = { ledger: [], cards: 0 };
    let down = true;
    const alert = createAlert({
      holding: hold.holding, broadcast: () => {}, bufferPush: () => {}, obs: null, tts: null, outputs: null, supportBar: null,
      logSupport: async (x) => { if (down) throw Object.assign(new Error('db away'), { code: '23505' }); n.ledger.push(x.eventId); return { duplicate: false }; },
      logUnpriced: async () => ({ duplicate: false }), ledgerRetryMs: [1], ledgerMaxAttempts: 1, sleep: noSleep,
    });
    const routes = {};
    createMoney({ alert, hold, economics: require('./economics'), persistEventCard: async () => null, broadcast: () => {}, bufferPush: () => {} })
      .registerMoneyRoutes({ post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} }, { requireInternal: (_q, _s, nx) => nx(), wrap: (fn) => fn });
    const r = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await quietly(() => routes['/chat/event']({ body: TIP }, r));
    s.open();
    await quietly(() => hold.pass());
    assert.deepEqual(n.ledger, []);
    assert.equal(s.lines().length, 1, 'still kept');
    down = false;
    await quietly(() => hold.pass());
    assert.deepEqual(n.ledger, ['alert:native:donation:donation:cs_2']);
  } finally { s.cleanup(); }
});

// The second review, should-fix 1: with the folders configured and NO usable key, every ingress
// refuses while the door is closed — never ok, never the ledger.
for (const why of ['missing', 'unreadable', 'too short']) {
  test(`no usable key (${why}), the door closed: Ko-fi, Patreon, /alert and /chat/event answer 503, Streamlabs dispatches nothing, the ledger refuses — nothing written, nothing fired`, async () => {
    const s = scratch();
    try {
      let fsUsed = fs;
      const env = { ...s.env };
      if (why === 'missing') env.BB_MONEY_KEY_FILE = path.join(s.dir, '..', 'no-such-key');
      if (why === 'too short') { env.BB_MONEY_KEY_FILE = path.join(s.dir, '..', 'short-key'); fs.writeFileSync(env.BB_MONEY_KEY_FILE, 'x'); }
      if (why === 'unreadable') fsUsed = { ...fs, readFileSync: (f, ...r) => { if (f === env.BB_MONEY_KEY_FILE) throw Object.assign(new Error('no'), { code: 'EACCES' }); return fs.readFileSync(f, ...r); } };
      const hold = await quietly(async () => createMoneyHold({ env, fs: fsUsed, sleep: noSleep }));
      const calls = [];
      const queries = [];
      const h = webhookRig({ hold, s, dispatch: async (x) => { calls.push(x); }, pool: watchedPool(queries) });
      const k = await h.kofi(KOFI);
      const p = await h.patreon(PATREON);
      const a = await alertRig({ hold, s, dispatch: async (x) => { calls.push(x); } })(ALERT);
      const n = { ledger: [], cards: 0 };
      const c = await chatEventRig(hold, n)(TIP);
      const handler = createStreamlabsHandler({ alert: { dispatch: async (x) => { calls.push(x); } }, hold });
      await quietly(async () => { handler({ type: 'donation', message: [{ _id: 'sl-k', name: 'x', amount: '1', currency: 'USD' }] }); await new Promise((x) => setTimeout(x, 10)); });
      assert.deepEqual([k.statusCode, p.statusCode, a.statusCode, c.statusCode], [503, 503, 503, 503]);
      assert.equal(k.headers['Retry-After'], '120');
      assert.equal(c.body.error, 'ledger_unavailable');
      assert.deepEqual(calls, [], 'nothing dispatched');
      assert.deepEqual(queries, [], 'no database query');
      assert.deepEqual(n.ledger, [], 'nothing credited');
      assert.equal(s.lines().length, 0, 'nothing kept');
      // The choke point refuses a path nobody listed.
      const alert = createAlert({ holding: hold.holding, broadcast: () => {}, bufferPush: () => {}, obs: null, tts: null, outputs: null, supportBar: null,
        logSupport: async () => { n.ledger.push('x'); return { duplicate: false }; }, logUnpriced: async () => ({ duplicate: false }) });
      await assert.rejects(alert.fireStreamEffects({ platform: 'native', eventType: 'donation', username: 'c', takeHomeUSD: 1, eventId: 'e' }), (e) => e.code === 'LEDGER_WRITE_FAILED');
      assert.deepEqual(n.ledger, []);
    } finally { s.cleanup(); }
  });
}

// What a kept line holds is exactly what the normal path reads (task 79): the lists in webhooks.js
// against the fields the code reads (a field the code starts reading must be added to the list, or a
// kept event would replay without it).
test('the kept Ko-fi and Patreon fields are exactly what their paths read', () => {
  const { KOFI_KEPT, PATREON_KEPT_ATTRIBUTES } = require('./webhooks.js');
  const src = fs.readFileSync(path.join(__dirname, 'webhooks.js'), 'utf8');
  const kofiReads = new Set([...src.matchAll(/\bdata\.([a-z_]+)\b/g)].map((m) => m[1]).filter((k) => !['verification_token', 'id'].includes(k)));
  assert.ok(kofiReads.size >= 10, `vacuity: ${kofiReads.size} Ko-fi reads`);
  assert.deepEqual([...kofiReads].sort(), [...KOFI_KEPT].sort());
  const pledges = fs.readFileSync(path.join(__dirname, 'patreon-pledges.js'), 'utf8');
  const handle = pledges.slice(pledges.indexOf('async function handle('), pledges.indexOf('return { handle };'));
  const reads = new Set([...handle.matchAll(/\ba\.([a-z_]+)\b/g), ...src.matchAll(/\b(?:a|attrs)\.([a-z_]+)\b/g)].map((m) => m[1]));
  assert.ok(reads.size >= 6, `vacuity: ${reads.size} Patreon reads`);
  for (const k of reads) assert.ok(PATREON_KEPT_ATTRIBUTES.includes(k), `the Patreon path reads ${k}, which a kept line does not hold`);
});

// END anchors: the two ingress files these tests drive were read whole.
test('vacuity: webhooks.js and money.js were read whole', () => {
  assert.match(fs.readFileSync(path.join(__dirname, 'webhooks.js'), 'utf8'), /module\.exports = \{ KOFI_KEPT, PATREON_KEPT_ATTRIBUTES, registerPaymentWebhooks, startStreamlabs, createStreamlabsHandler, safeEqual, createSeenStore, createReplayGuard \};\s*$/);
  assert.match(fs.readFileSync(path.join(__dirname, 'money.js'), 'utf8'), /KIND_POLICY, COIN_KINDS, MONEY_KINDS,\s*\};\s*$/);
});
