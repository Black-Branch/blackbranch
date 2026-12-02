// The webhook output's pure parts (webhook-out.js): the address check (every refused class, and the
// pin against rebinding), the signature (a known vector), the event catalog held to its emitters,
// and the bounded body. The queue, retries, log and restart run against a real database in
// webhook-out.db.test.js.

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  EVENTS, ALERT_KINDS, alertEventFor, signature, checkUrlShape, resolveChecked, encodeEvent, MAX_BODY,
} = require('./webhook-out');

const SUBNET = '172.29.83.0/24';
const answers = (map) => async (host) => { if (!(host in map)) throw new Error('ENOTFOUND'); return map[host].map((address) => ({ address })); };

test('the signature: HMAC-SHA256 over "<t>.<body>", Stripe-shaped (known vector, computed with openssl)', () => {
  // printf '%s' '1700000000.{"id":"e1","type":"test"}' | openssl dgst -sha256 -hmac 'bbwh_testsecret'
  assert.equal(signature('bbwh_testsecret', 1700000000, '{"id":"e1","type":"test"}'),
    't=1700000000,v1=9b5c9291acbfaedf1427ab330a8cb76f16f2031e8344ccf8b95b087838b20ae3');
});

test('the signing secret is random and stored encrypted — nothing derives it', () => {
  const src = fs.readFileSync(path.join(__dirname, 'webhook-out.js'), 'utf8');
  assert.match(src, /const newSecret = \(\) => `bbwh_\$\{crypto\.randomBytes\(30\)\.toString\('base64url'\)\}`;/);
  assert.match(src, /encryptSecret\(secretAad\(newId\), secret, masterKey\)/, 'add stores the ciphertext');
  assert.match(src, /encryptSecret\(secretAad\(id\), secret, masterKey\)/, 'rotate stores the ciphertext');
  assert.doesNotMatch(src, /createHmac\('sha256', (serverSecret|masterKey)\)/, 'a secret derived from a server secret is back');
  assert.match(src, /RETRY_MS, MAX_TRIES, MAX_PENDING, LOG_KEEP, MAX_BODY,\n\};\n$/, 'vacuity: read to its end');
});

test('the address shape: https only, no user or password, no fragment', () => {
  assert.equal(checkUrlShape('https://hooks.example.test/x?y=1').ok, true);
  for (const [raw, re] of [
    ['http://hooks.example.test/x', /only https/], ['ftp://x.example.test', /only https/], ['', /needed/],
    ['not a url', /not a web address/], ['https://u:p@hooks.example.test/', /user name or password/],
    ['https://hooks.example.test/#frag', /fragment/], [`https://x.example.test/${'a'.repeat(500)}`, /500/],
  ]) {
    const r = checkUrlShape(raw);
    assert.equal(r.ok, false, raw);
    assert.match(r.error, re, raw);
  }
});

test('every refused address class, by literal and by name — the backup target\'s rule', async () => {
  const refused = {
    '127.0.0.1': /loopback/, '::1': /loopback/, '169.254.169.254': /link-local — cloud metadata/, 'fe80::1': /link-local/,
    '100.100.100.200': /carrier-grade NAT/, '224.0.0.1': /multicast/, '0.0.0.0': /unspecified/, '172.17.0.1': /Docker's default bridge/,
    '172.29.83.5': /the bundle's own network/, '::ffff:127.0.0.1': /loopback/, 'fd00:ec2::254': /AWS instance metadata/, '240.0.0.1': /reserved/,
  };
  for (const [addr, re] of Object.entries(refused)) {
    const r = await resolveChecked(addr, { lookup: answers({}), subnet: SUBNET });
    assert.equal(r.ok, false, addr);
    assert.match(r.error, re, addr);
    assert.match(r.error, /never webhook endpoints/, addr);
    // The same address behind a name is refused just the same.
    const n = await resolveChecked('hooks.example.test', { lookup: answers({ 'hooks.example.test': [addr] }), subnet: SUBNET });
    assert.equal(n.ok, false, `name → ${addr}`);
    assert.match(n.error, /^hooks\.example\.test resolves to /);
  }
  for (const name of ['localhost', 'a.localhost', 'metadata.google.internal']) {
    const r = await resolveChecked(name, { lookup: answers({ [name]: ['203.0.113.7'] }), subnet: SUBNET });
    assert.equal(r.ok, false, name);
    assert.match(r.error, /names this machine or a cloud's metadata service/, name);
  }
  // A name that ALSO points at loopback is refused, not filtered down to its good answer.
  const both = await resolveChecked('hooks.example.test', { lookup: answers({ 'hooks.example.test': ['203.0.113.7', '127.0.0.1'] }), subnet: SUBNET });
  assert.equal(both.ok, false);
  const none = await resolveChecked('gone.example.test', { lookup: answers({}), subnet: SUBNET });
  assert.match(none.error, /does not resolve/);
});

test('private and public addresses are allowed — a home server is a real endpoint', async () => {
  // The private addresses are assembled at run time: the public cut holds the whole tree at zero literals.
  const privateOnes = [[10, 0, 0, 5], [192, 168, 1, 20], [172, 16, 4, 4]].map((o) => o.join('.'));
  for (const addr of [...privateOnes, ['fd12', '', '1'].join(':'), '203.0.113.7']) {
    const r = await resolveChecked('hooks.example.test', { lookup: answers({ 'hooks.example.test': [addr] }), subnet: SUBNET });
    assert.equal(r.ok, true, addr);
    assert.ok(r.address, addr);
  }
});

test('the pin: each attempt resolves once and connects to the address it judged — a name re-pointed to loopback is refused', async () => {
  let n = 0;
  const flip = async () => [{ address: n++ === 0 ? '203.0.113.7' : '127.0.0.1' }];
  const first = await resolveChecked('hooks.example.test', { lookup: flip, subnet: SUBNET });
  assert.deepEqual([first.ok, first.address], [true, '203.0.113.7']);
  const second = await resolveChecked('hooks.example.test', { lookup: flip, subnet: SUBNET });
  assert.equal(second.ok, false);
  assert.match(second.error, /loopback/);
});

test('the catalog is the ONE list, and every entry has an emitter', () => {
  const ids = EVENTS.map((e) => e.id);
  assert.deepEqual(ids, ['sub', 'gift', 'tip', 'cheer', 'stream.start', 'stream.end', 'timer.low', 'timer.recovered', 'timer.zero']);
  for (const e of EVENTS) assert.ok(e.label && e.description, e.id);
  // The four alert events come from alert.js's fan-out (alertEventFor); the others are emitted by name.
  const src = ['index.js', 'timer.js'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  for (const id of ids.filter((x) => !['sub', 'gift', 'tip', 'cheer'].includes(x))) {
    assert.match(src, new RegExp(`emit\\('${id.replace('.', '\\.')}'`), `nothing emits ${id}`);
  }
  assert.match(fs.readFileSync(path.join(__dirname, 'alert.js'), 'utf8'), /outputs\.alert\(\{/, 'alert.js hands every celebrated alert to the output');
});

test('every alert kind a producer sends is a deliberate choice of event', () => {
  // The producers' literal kinds: stream-ingest's normalizers, the Ko-fi/Patreon/Streamlabs webhooks, the site's own.
  const files = [
    ...['alerts.js'].map((f) => path.join(__dirname, '..', 'stream-ingest', 'lib', f)),
    ...fs.readdirSync(path.join(__dirname, '..', 'stream-ingest', 'platforms')).filter((f) => f.endsWith('.js') && !f.includes('.test.'))
      .map((f) => path.join(__dirname, '..', 'stream-ingest', 'platforms', f)),
    path.join(__dirname, 'webhooks.js'), path.join(__dirname, 'money.js'),
  ];
  const kinds = new Set();
  for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/eventType: '([a-z-]+)'/g)) kinds.add(m[1]);
  assert.ok(kinds.size >= 15, `vacuity: only ${kinds.size} kinds read`);
  const listed = new Set(Object.values(ALERT_KINDS).flatMap((s) => [...s]));
  for (const k of kinds) assert.ok(listed.has(k), `the producer kind "${k}" is in no event's list (webhook-out.js)`);
  assert.equal(alertEventFor('bits'), 'cheer');
  assert.equal(alertEventFor('giftbomb'), 'gift');
  assert.equal(alertEventFor('membership-milestone'), 'sub');
  assert.equal(alertEventFor('superchat'), 'tip');
  assert.equal(alertEventFor('something-new'), 'tip');
});

test('the body is bounded: a long message goes first, an impossible body is refused', () => {
  const small = encodeEvent({ id: 'e', type: 'tip', time: 't', data: { message: 'hi' } });
  assert.equal(JSON.parse(small).data.message, 'hi');
  const long = encodeEvent({ id: 'e', type: 'tip', time: 't', data: { message: 'x'.repeat(MAX_BODY) } });
  assert.ok(Buffer.byteLength(long) <= MAX_BODY);
  assert.deepEqual([JSON.parse(long).data.message, JSON.parse(long).data.messageTruncated], ['', true]);
  assert.equal(encodeEvent({ id: 'e', type: 'tip', time: 't', data: { label: 'x'.repeat(MAX_BODY) } }), null);
});

// Vacuity anchor: the module's export list is its last line, so a short read of the file fails here.
test('vacuity: webhook-out.js was read to its end', () => {
  assert.match(fs.readFileSync(path.join(__dirname, 'webhook-out.js'), 'utf8'), /RETRY_MS, MAX_TRIES, MAX_PENDING, LOG_KEEP, MAX_BODY,\n\};\n$/);
});
