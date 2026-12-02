// ws-hub.js broadcastAlert: the hub keeps the on-stream alerts of the last 15 s (task 116) and hands
// them to EVERY alert overlay that connects inside that window; each alert carries an id that
// reveals nothing, and the page skips an id it has shown (overlay-alert.html; overlay-generic.test.js
// tests that half). REAL sockets: what arrives on the connect path is the thing under test.
//
// Run: node --test ws-alert-hold.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { createWsHub } = require('./ws-hub');

const INTERNAL = 'Bearer test-secret';
const alert = (n) => ({ type: 'showAlert', platform: 'kofi', eventType: 'donation', username: `Donor${n}`, label: 'donated on ko-fi', canonicalId: `c${n}` });

async function rig(opts = {}) {
  const server = http.createServer();
  const hub = createWsHub({ server, isInternalUpgrade: (h) => h.authorization === INTERNAL, connectFrames: [() => ({ type: 'timerState', running: false })], ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `ws://127.0.0.1:${server.address().port}`;
  const open = [];
  /** A socket and every frame it receives. */
  const connect = (query = '', headers = {}) => new Promise((resolve, reject) => {
    const frames = [];
    const ws = new WebSocket(`${base}/${query}`, { headers });
    ws.on('message', (d) => frames.push(JSON.parse(String(d))));
    ws.once('error', reject);
    ws.once('open', () => { open.push(ws); resolve({ ws, frames, alerts: () => frames.filter((f) => f.type === 'showAlert') }); });
  });
  const settle = () => new Promise((r) => setTimeout(r, 150));
  const close = async () => {
    for (const ws of open) ws.terminate();
    hub.wss.close();
    await new Promise((r) => server.close(r));
  };
  return { hub, connect, settle, close };
}
const names = (s) => s.alerts().map((f) => f.username);
const drop = (s) => new Promise((res) => { s.ws.once('close', res); s.ws.close(); });

test('no alert overlay connected: an alert overlay that connects gets the alerts of the window — after its state frames, in order, the public form with its id', async () => {
  const r = await rig();
  try {
    const viewer = await r.connect();
    r.hub.broadcastAlert(alert(1));
    r.hub.broadcastAlert(alert(2));
    await r.settle();
    assert.deepEqual(names(viewer), ['Donor1', 'Donor2'], 'every socket still gets the alert as it fires');
    const overlay = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(overlay), ['Donor1', 'Donor2'], 'the overlay got the alerts it missed, in order');
    assert.deepEqual(overlay.frames.map((f) => f.type), ['hello', 'timerState', 'showAlert', 'showAlert'], 'state first, then the alerts');
    assert.equal(overlay.alerts()[0].canonicalId, undefined, 'a held alert is the public frame');
    assert.deepEqual(overlay.alerts().map((f) => f.alertId), viewer.alerts().map((f) => f.alertId), 'the same alert, the same id, live or held');
    assert.equal(viewer.alerts().length, 2, 'the viewer was never handed them again');
  } finally { await r.close(); }
});

test('two alert sources (two scenes, a second canvas): BOTH get a held alert, with the same id', async () => {
  const r = await rig();
  try {
    r.hub.broadcastAlert(alert(1));
    const a = await r.connect('?overlay=alert');
    const b = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(a), ['Donor1']);
    assert.deepEqual(names(b), ['Donor1'], 'the second source got nothing: the first took it');
    assert.equal(a.alerts()[0].alertId, b.alerts()[0].alertId);
  } finally { await r.close(); }
});

test('a viewer calling itself the alert overlay takes nothing from the real one: not by connecting first, not by staying connected', async () => {
  const r = await rig();
  try {
    const parked = await r.connect('?overlay=alert'); // open before the alert: nothing is "delivered" to it alone
    r.hub.broadcastAlert(alert(1));
    const drain = await r.connect('?overlay=alert'); // and one that connects first, after it
    await r.settle();
    const real = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(parked), ['Donor1']); assert.deepEqual(names(drain), ['Donor1']);
    assert.deepEqual(names(real), ['Donor1'], 'the real overlay lost the alert to another socket');
  } finally { await r.close(); }
});

test('an overlay that got the alert live, dropped and came back inside the window is handed it again — the same id, for the page to skip', async () => {
  const r = await rig();
  try {
    const first = await r.connect('?overlay=alert');
    r.hub.broadcastAlert(alert(1));
    await r.settle();
    assert.deepEqual(names(first), ['Donor1']);
    await drop(first);
    const back = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(back), ['Donor1']);
    assert.equal(back.alerts()[0].alertId, first.alerts()[0].alertId, 'the page can only skip it by its id');
  } finally { await r.close(); }
});

test('never to a socket that is not the alert overlay: a page with no overlay word, another overlay kind, a junk word, a resume URL, or an internal socket naming itself one', async () => {
  const r = await rig();
  try {
    r.hub.broadcastAlert(alert(1));
    const others = [await r.connect(), await r.connect('?overlay=poll'), await r.connect('?overlay=ALERT'), await r.connect('?since=1&epoch=ab'),
      await r.connect('?overlay=alert', { authorization: INTERNAL })];
    await r.settle();
    for (const o of others) assert.deepEqual(o.alerts(), [], 'a socket that is not the alert overlay was handed a held alert');
    const overlay = await r.connect('?overlay=alert&since=1&epoch=ab');
    await r.settle();
    assert.deepEqual(names(overlay), ['Donor1'], 'vacuity: it was still held for the overlay');
  } finally { await r.close(); }
});

test('bounded in count: the newest ten are handed over, the older ones are not', async () => {
  const r = await rig();
  try {
    for (let i = 1; i <= 13; i++) r.hub.broadcastAlert(alert(i));
    const overlay = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(overlay), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => `Donor${i}`));
  } finally { await r.close(); }
});

test('bounded in age: an alert older than 15 s is not handed over', async () => {
  let t = 1_000_000;
  const r = await rig({ now: () => t });
  try {
    r.hub.broadcastAlert(alert(1));
    t += 10_000;
    r.hub.broadcastAlert(alert(2));
    t += 5_001; // alert 1 is 15.001 s old, alert 2 5.001 s
    const overlay = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(names(overlay), ['Donor2']);
    t += 10_000; // alert 2 is 15.001 s old now
    const later = await r.connect('?overlay=alert');
    await r.settle();
    assert.deepEqual(later.alerts(), [], 'aged out');
  } finally { await r.close(); }
});

test('the id reveals nothing: a random part of this start plus a counter, never the payment, the person or the ledger key', async () => {
  const r = await rig();
  const r2 = await rig();
  try {
    const viewer = await r.connect();
    r.hub.broadcastAlert({ ...alert(1), eventId: 'kofi-tx-1' });
    r.hub.broadcastAlert(alert(2));
    const other = await r2.connect();
    r2.hub.broadcastAlert(alert(1));
    await r.settle();
    const [a, b] = viewer.alerts().map((f) => f.alertId);
    const c = other.alerts()[0].alertId;
    for (const id of [a, b, c]) assert.match(id, /^[0-9a-f]{16}\.[0-9]+$/);
    assert.notEqual(a, b, 'one id per alert');
    assert.equal(a.split('.')[0], b.split('.')[0], 'one random part per start');
    assert.notEqual(a.split('.')[0], c.split('.')[0], 'another start, another random part');
    assert.ok(!a.includes('Donor') && !a.includes('kofi'), 'nothing of the payment in the id');
  } finally { await r.close(); await r2.close(); }
});

// ── the wiring (source, read whole: the END anchors are last) ───────────────────────────────────
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

test('every on-stream alert goes out through broadcastAlert: alert.js sends showAlert only that way, and index.js hands it the hub\'s', () => {
  const alertSrc = read('alert.js');
  assert.equal((alertSrc.match(/buildShowAlert\(\{/g) || []).length, 1, 'one place builds the frame');
  assert.match(alertSrc, /\n\s*showAlert\(buildShowAlert\(\{ \.\.\.input, platform, eventType, username, amount \}\)\);/, 'it goes out through showAlert');
  assert.doesNotMatch(alertSrc, /broadcast\(buildShowAlert/, 'never through the plain broadcast');
  const index = read('index.js');
  assert.match(index, /const \{ wss, msgBuffer, broadcast, broadcastAlert, /, 'index.js takes the hub\'s broadcastAlert');
  assert.match(index, /const alert = createAlert\(\{[^}]*\bshowAlert: broadcastAlert,/, 'and hands it to createAlert');
});

test('the replay of kept events starts once the settings, the timer\'s load and the port are all there — and with no wait after them (the hub holds an alert for the overlay instead)', () => {
  const index = read('index.js');
  const m = /\nPromise\.all\(\[instanceConfig\.ready, timerReady, listening\]\)\n\s*\.then\(\(\) => \{ if \(!shuttingDown\) moneyHold\.start\(\); \}, /.exec(index);
  assert.ok(m, 'the replay\'s start waits on the timer\'s load in its own words, not only through the port');
  assert.doesNotMatch(index, /REPLAY_AFTER_LISTEN_MS/, 'the old wait is gone');
  // The port itself opens only after the timer's load (the listener is inside timerReady.then).
  assert.match(index, /\ntimerReady\.then\(\(\) => \{\n\s*if \(shuttingDown\) return;\n\s*server\.listen\(listenAt\.port, listenAt\.host, \(\) => \{\n[^\n]*\n\s*portOpen\(\);\n\s*\}\);\n\}\);/);
});

// END anchors: both files were read whole.
test('vacuity: index.js and alert.js were read to their ends', () => {
  assert.match(read('index.js'), /process\.on\('unhandledRejection', \(err\) => \{\n[^\n]*\n\}\);\s*$/);
  assert.match(read('alert.js'), /module\.exports = \{ createAlert, [^}]*\};\s*$/);
});
