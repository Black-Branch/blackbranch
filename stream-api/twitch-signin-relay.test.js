// The Twitch sign-in relay (twitch-signin-relay.js): MAS's token request for "Continue with Twitch"
// comes here, goes on to Twitch, and Twitch's answer goes back with its `scope` list made the
// space-separated string RFC 6749 names — the one shape MAS 1.26 reads. Without it every Twitch
// callback is a 500 ("invalid type: sequence, expected a string").
//
// A real express app on a real port, the module exactly as index.js mounts it; only the outbound
// fetch is a fake, so every test can see what would have gone to Twitch — and that nothing did.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createTwitchSigninRelay, registerTwitchSigninRelay, TWITCH_TOKEN_URL, RELAY_PATH } = require('./twitch-signin-relay');

const PAIR = { clientId: 'casey0client0id0000000000000', clientSecret: 'casey0secret0000000000000000' };
const CODE = 'code-0123456789abcdef';
const ACCESS = 'access-token-should-never-be-logged';
const REFRESH = 'refresh-token-should-never-be-logged';
const ID_TOKEN = 'idtoken-header.idtoken-claims.idtoken-signature'; // opaque to the relay: never parsed, passed back as is
// Twitch's real answer shape and field order (measured: the list is what breaks MAS).
const TWITCH_OK = { access_token: ACCESS, expires_in: 14124, id_token: ID_TOKEN, refresh_token: REFRESH, scope: ['openid', 'user:read:email'], token_type: 'bearer' };

function form(over = {}) {
  return new URLSearchParams({
    grant_type: 'authorization_code', code: CODE, redirect_uri: 'https://matrix.site.test/upstream/callback/01M6W7E48SP2C7JKD41P73GKF0',
    code_verifier: 'v'.repeat(43), client_id: PAIR.clientId, client_secret: PAIR.clientSecret, ...over,
  }).toString();
}

/** A fake fetch answering `answer` (status, JSON or text), recording every call. */
function fakeFetch(answer = { status: 200, json: TWITCH_OK }) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (answer.hang) {
      return await new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason || new Error('aborted'))));
    }
    if (answer.throws) throw new Error('connect ECONNREFUSED');
    const text = answer.text ?? JSON.stringify(answer.json);
    return new Response(text, { status: answer.status, headers: { 'content-type': answer.type || 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

async function boot(t, { pair = () => PAIR, fetchImpl = fakeFetch(), limits, logs = [] } = {}) {
  const app = express();
  // The same global parser index.js has, so a JSON body reaches the relay exactly as it would there.
  app.use(express.json());
  const log = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const relay = createTwitchSigninRelay({ pair, fetchImpl, limits, log });
  registerTwitchSigninRelay(app, { wrap: (fn) => (q, s, n) => Promise.resolve(fn(q, s, n)).catch(n), relay });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}${RELAY_PATH}`;
  const post = (body = form(), headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body });
  return { post, fetchImpl, logs, relay, port: server.address().port };
}

test('a scope LIST from Twitch reaches MAS as one space-separated string; nothing else changes', async (t) => {
  const { post, fetchImpl } = await boot(t);
  const r = await post();
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.scope, 'openid user:read:email');
  const { scope: _a, ...rest } = body; const { scope: _b, ...want } = TWITCH_OK;
  assert.deepEqual(rest, want, 'every other field as Twitch sent it (the id token untouched: MAS verifies it against Twitch)');
  assert.equal(r.headers.get('cache-control'), 'no-store', 'a token answer is never cached (RFC 6749 5.1)');
  assert.equal(r.headers.get('x-signin-relay'), 'twitch');
  assert.equal(fetchImpl.calls.length, 1);
});

test('the request goes to exactly Twitch\'s token endpoint, with the body MAS sent, and no redirect followed', async (t) => {
  const { post, fetchImpl } = await boot(t);
  const sent = form();
  await post(sent, { authorization: 'Bearer something-else', host: 'evil.test' });
  const [c] = fetchImpl.calls;
  assert.equal(c.url, 'https://id.twitch.tv/oauth2/token');
  assert.equal(TWITCH_TOKEN_URL, 'https://id.twitch.tv/oauth2/token');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.body, sent, 'the form exactly as received');
  assert.equal(c.init.redirect, 'error');
  assert.ok(c.init.signal instanceof AbortSignal, 'a deadline rides on the call');
  const h = new Headers(c.init.headers);
  assert.equal(h.get('content-type'), 'application/x-www-form-urlencoded');
  assert.equal(h.get('authorization'), null, 'no header of the caller is passed on');
});

test('a scope string, and no scope at all, pass unchanged', async (t) => {
  for (const [name, json] of [['string', { ...TWITCH_OK, scope: 'openid user:read:email' }], ['absent', (({ scope: _scope, ...x }) => x)(TWITCH_OK)]]) {
    const { post } = await boot(t, { fetchImpl: fakeFetch({ status: 200, json }) });
    const body = await (await post()).json();
    assert.deepEqual(body, json, `${name}: as Twitch sent it`);
    assert.equal(Object.hasOwn(body, 'scope'), name === 'string', `${name}: no scope is invented`);
  }
});

test('a wrong pair is refused and never forwarded — a wrong id, a wrong secret, a missing one', async (t) => {
  const { post, fetchImpl } = await boot(t);
  for (const over of [{ client_secret: 'x'.repeat(28) }, { client_id: 'y'.repeat(28) }, { client_secret: '' }, { client_secret: PAIR.clientSecret.slice(0, -1) }]) {
    const r = await post(form(over));
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { error: 'invalid_client', error_description: 'This is not the Twitch app this server signs in with.' });
    assert.equal(r.headers.get('x-signin-relay'), 'refused');
  }
  const r = await post(new URLSearchParams({ grant_type: 'authorization_code', code: CODE }).toString());
  assert.equal(r.status, 401, 'no pair in the body at all');
  assert.equal(fetchImpl.calls.length, 0, 'nothing reached Twitch');
});

test('a field given twice is refused: what is checked must be what Twitch reads', async (t) => {
  const { post, fetchImpl } = await boot(t);
  for (const dup of ['client_id', 'client_secret', 'grant_type', 'code']) {
    const r = await post(`${form()}&${dup}=other`);
    assert.equal(r.status, 400, dup);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('only the authorization-code grant is relayed', async (t) => {
  const { post, fetchImpl } = await boot(t);
  for (const g of ['refresh_token', 'client_credentials', 'password', '']) {
    const r = await post(form({ grant_type: g }));
    assert.equal(r.status, 400, g);
    assert.equal((await r.json()).error, 'unsupported_grant_type');
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('no Twitch pair saved on this server: refused, never forwarded', async (t) => {
  for (const pair of [() => ({ clientId: null, clientSecret: null }), () => ({ clientId: PAIR.clientId, clientSecret: '' }), () => { throw new Error('stored credential cannot be read'); }]) {
    const { post, fetchImpl } = await boot(t, { pair });
    const r = await post();
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: 'temporarily_unavailable', error_description: 'Twitch sign-in is not set up on this server.' });
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test('a request that came through the front door, or from a browser, is refused: the relay is for the sign-in service only', async (t) => {
  const { post, fetchImpl } = await boot(t);
  for (const h of [{ 'cf-connecting-ip': '203.0.113.9' }, { 'x-forwarded-for': '203.0.113.9' }, { forwarded: 'for=203.0.113.9' }, { 'sec-fetch-site': 'same-origin' }]) {
    const r = await post(form(), h);
    assert.equal(r.status, 403, Object.keys(h)[0]);
    assert.equal((await r.json()).error, 'access_denied');
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('only a form body is read; JSON, an oversized body and a slow body are refused', async (t) => {
  const { post, fetchImpl, port } = await boot(t, { limits: { bodyMs: 300 } });
  let r = await post(JSON.stringify({ client_id: PAIR.clientId }), { 'content-type': 'application/json' });
  assert.equal(r.status, 400);
  r = await post(form({ code: 'c'.repeat(9000) }));
  assert.equal(r.status, 413);
  // A body that never finishes: refused at the body deadline, not held open.
  const started = Date.now();
  const status = await new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port, path: RELAY_PATH, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '500' } }, (res) => { res.resume(); resolve(res.statusCode); });
    q.on('error', () => resolve('closed'));
    q.write('grant_type=authorization_code&');
  });
  assert.ok(status === 408 || status === 'closed', `a stalled body ends (${status})`);
  assert.ok(Date.now() - started < 3000, 'within the body deadline');
  assert.equal(fetchImpl.calls.length, 0);
});

test('Twitch\'s own refusals pass through with their status and words', async (t) => {
  for (const [status, json] of [[400, { status: 400, message: 'Invalid authorization code' }], [403, { status: 403, message: 'invalid client secret' }], [400, { error: 'invalid_grant', scope: ['openid'] }]]) {
    const { post } = await boot(t, { fetchImpl: fakeFetch({ status, json }) });
    const r = await post();
    assert.equal(r.status, status);
    const body = await r.json();
    assert.deepEqual(body, Array.isArray(json.scope) ? { ...json, scope: 'openid' } : json);
    assert.equal(r.headers.get('x-signin-relay'), 'twitch');
  }
});

test('a slow, a dead, an oversized or an unreadable Twitch answer is bounded: a fixed sentence, never held', async (t) => {
  const cases = [
    ['slow', { hang: true }, 'Twitch did not answer in time.'],
    ['dead', { throws: true }, 'Twitch did not answer in time.'],
    ['oversized', { status: 200, text: JSON.stringify({ ...TWITCH_OK, pad: 'p'.repeat(70_000) }) }, 'Twitch\'s answer could not be read.'],
    ['not JSON', { status: 502, text: '<html>Bad gateway</html>', type: 'text/html' }, 'Twitch\'s answer could not be read.'],
    ['JSON but not an object', { status: 200, text: '["a"]' }, 'Twitch\'s answer could not be read.'],
  ];
  for (const [name, answer, words] of cases) {
    const { post } = await boot(t, { fetchImpl: fakeFetch(answer), limits: { deadlineMs: 400 } });
    const started = Date.now();
    const r = await post();
    assert.equal(r.status, 502, name);
    assert.deepEqual(await r.json(), { error: 'temporarily_unavailable', error_description: words }, name);
    assert.ok(Date.now() - started < 2500, `${name}: answered within the deadline`);
  }
});

test('a busy night: 100 sign-ins carrying the pair from MAS\'s one address inside a minute all go through', async (t) => {
  const { post, fetchImpl } = await boot(t);
  // One after another, as MAS sends them (the in-flight ceiling is its own test, below).
  const answers = [];
  for (let i = 0; i < 100; i++) answers.push(await post());
  assert.deepEqual([...new Set(answers.map((r) => r.status))], [200], 'none refused by address');
  assert.equal(fetchImpl.calls.length, 100);
});

test('junk is capped per address, and never locks out the pair from that same address', async (t) => {
  const { post, fetchImpl } = await boot(t);
  const wrong = [];
  for (let i = 0; i < 31; i++) wrong.push((await post(form({ client_secret: 'wrong' }))).status);
  assert.deepEqual(wrong.slice(0, 30), Array(30).fill(401), 'refused as a wrong pair up to the cap');
  assert.equal(wrong[30], 429, 'past the cap: slow down');
  for (const junk of [form({ grant_type: 'refresh_token' }), `${form()}&code=again`]) assert.equal((await post(junk)).status, 429, 'malformed and wrong-grant requests count as junk');
  assert.equal(fetchImpl.calls.length, 0, 'no junk reached Twitch');
  const r = await post();
  assert.equal(r.status, 200, 'the pair from the SAME address, right after, still goes through');
  assert.equal((await r.json()).scope, 'openid user:read:email');
  assert.equal(fetchImpl.calls.length, 1);
});

test('calls to Twitch in flight are capped', async (t) => {
  const { post, fetchImpl } = await boot(t, { fetchImpl: fakeFetch({ hang: true }), limits: { maxInFlight: 2, deadlineMs: 600 } });
  const held = [post(), post()];
  await new Promise((r) => setTimeout(r, 100));
  const r = await post();
  assert.equal(r.status, 503);
  assert.equal(fetchImpl.calls.length, 2);
  for (const h of await Promise.all(held)) assert.equal(h.status, 502);
});

test('nothing of the body or of Twitch\'s answer is ever logged', async (t) => {
  const logs = [];
  const { post } = await boot(t, { logs });
  await post();
  await post(form({ client_secret: 'wrong-secret-also-not-logged' }));
  await post(form({ grant_type: 'refresh_token' }));
  const all = logs.join('\n');
  assert.ok(logs.length >= 2, `vacuity: the relay logged its outcomes (${logs.length} lines)`);
  for (const s of [CODE, ACCESS, REFRESH, ID_TOKEN, PAIR.clientSecret, PAIR.clientId, 'wrong-secret-also-not-logged', 'code_verifier', 'v'.repeat(43)]) {
    assert.ok(!all.includes(s), `the log holds ${s.slice(0, 12)}…`);
  }
});

test('restart: a new relay reads the saved pair afresh — the old pair is refused, the new one relayed', async (t) => {
  let saved = PAIR;
  const first = await boot(t, { pair: () => saved });
  assert.equal((await first.post()).status, 200);
  saved = { clientId: PAIR.clientId, clientSecret: 'casey0secret0rotated00000000' };
  // The pair is read per request, so a saved change applies at once — and after a restart too.
  assert.equal((await first.post()).status, 401, 'the old secret, after the owner saved a new one');
  const second = await boot(t, { pair: () => saved });
  assert.equal((await second.post()).status, 401, 'restarted: the old secret is still refused');
  assert.equal((await second.post(form({ client_secret: saved.clientSecret }))).status, 200, 'restarted: the new one is relayed');
});

test('retry: after Twitch failed once, the same request goes through (nothing stays held)', async (t) => {
  let fail = true;
  const inner = fakeFetch();
  const flaky = async (url, init) => { if (fail) { fail = false; throw new Error('ECONNRESET'); } return inner(url, init); };
  const { post } = await boot(t, { fetchImpl: flaky, limits: { maxInFlight: 1 } });
  assert.equal((await post()).status, 502);
  const r = await post();
  assert.equal(r.status, 200, 'the in-flight slot was given back');
  assert.equal((await r.json()).scope, 'openid user:read:email');
});

test('wiring: index.js mounts the relay with the saved pair, outside the shared-secret check, and the route is in the frozen surface', () => {
  const index = readFileSync(join(__dirname, 'index.js'), 'utf8');
  assert.match(index, /registerTwitchSigninRelay\(app, \{ wrap, relay: createTwitchSigninRelay\(\{ pair: twitchSigninPair \}\) \}\)/);
  assert.match(index, /instanceConfig\.get\('signin\.twitch\.clientId'\)/);
  assert.match(index, /instanceConfig\.get\('signin\.twitch\.clientSecret'\)/);
  const snap = JSON.parse(readFileSync(join(__dirname, 'route-surface.snapshot.json'), 'utf8'));
  assert.ok(snap.routes.includes('POST /signin/twitch/token [PUBLIC]'), 'the route is a reviewed line of the contract');
  const src = readFileSync(join(__dirname, 'twitch-signin-relay.js'), 'utf8');
  assert.deepEqual(src.match(/https?:\/\/[^\s'"`]+/g), ['https://id.twitch.tv/oauth2/token'], 'one upstream, a constant');
  assert.doesNotMatch(src, /console\.log\([^)]*(?:body|raw|text|answer)/, 'no body or answer handed to the log');
  // Vacuity anchor (END of file): the scan read the real module.
  assert.ok(src.length > 2000 && src.includes('normaliseScope'), 'vacuity: the relay source was read');
});
