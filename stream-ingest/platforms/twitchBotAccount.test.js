// Which account the Twitch reader signs in as: the older pair in .env until an account is connected on
// the site, then that account, then nobody or the older pair again. The real token module, platform
// starter, reader and pipeline; a fake tmi.js, a fake site (web's /api/internal/twitch-bot) and a
// fake stream-api. The tests run in order: each starts where the one before it ended.
//
// Run: node --test platforms/twitchBotAccount.test.js

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'twitch-bot-account-'));
Object.assign(process.env, {
  STREAM_API_URL: 'http://stream-api.test', STREAM_API_SECRET: 'made-up-internal', WEB_INTERNAL_URL: 'http://web.test:3000/',
  TWITCH_CHANNEL: 'casey', TWITCH_BROADCASTER_ID: '555', TWITCH_BOT_USERNAME: 'EnvBot', TWITCH_OAUTH_TOKEN: 'env-access-1', TWITCH_REFRESH_TOKEN: 'env-refresh-1',
  TWITCH_TOKEN_STATE_PATH: join(dir, 'twitch-token.json'),
});

const { startTwitch } = await import('./twitch.js');
const { createPlatformStarter } = await import('../lib/platformStarter.js');
const { choosePlatforms } = await import('../lib/platformsEnv.js');
const { twitchStatus } = await import('../lib/poller.js');
const token = await import('../lib/twitchToken.js');

const sha = (t) => createHash('sha256').update(t).digest('hex');
const connected = (n, login = 'sitebot', connectedAt = '2026-12-21 12:00:00.000001+00') => ({ state: 'connected', login, connectedAt, token: `site-access-${n}` });
let site = null;              // what the site answers; null = it is down
const asks = [], chat = [], thirdParty = [], helix = [], lines = [];
let badTokens = new Set();    // what Twitch refuses (login and Helix)
let duringHelix = null;       // runs once while a Helix request is out

const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'http://web.test:3000/api/internal/twitch-bot') {
    const body = JSON.parse(init.body);
    asks.push({ auth: init.headers.Authorization, ...body });
    if (!site) throw new Error('ECONNREFUSED');
    return json(200, typeof site === 'function' ? site(body) : site);
  }
  if (u.startsWith('https://twitchtokengenerator.com/')) { thirdParty.push(u); return json(200, { token: `env-access-${thirdParty.length + 1}`, refresh: 'env-refresh-1' }); }
  if (u === 'https://id.twitch.tv/oauth2/validate') { const t = init.headers.Authorization.replace(/^\w+ /, ''); return json(200, { client_id: `app-of-${t}`, expires_in: 9000 }); }
  if (u.startsWith('https://api.twitch.tv/helix/streams')) {
    const t = init.headers.Authorization.replace('Bearer ', '');
    helix.push({ token: t, app: init.headers['Client-Id'] });
    if (duringHelix) { const f = duringHelix; duringHelix = null; await f(); }
    return badTokens.has(t) ? json(401, {}) : json(200, { data: [] });
  }
  if (u === 'http://stream-api.test/chat') { chat.push(JSON.parse(init.body)); return json(200, { id: null }); }
  return json(200, {});
};
const real = { log: console.log, warn: console.warn };
for (const k of ['log', 'warn']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };

const clients = [];
class Client {
  constructor(config) { this.config = config; this.listeners = new Map(); this.said = []; clients.push(this); }
  on(ev, fn) { this.listeners.set(ev, fn); }
  removeListener(ev) { this.listeners.delete(ev); }
  removeAllListeners() { this.listeners.clear(); }
  connect() {
    const password = this.config.identity?.password?.replace('oauth:', '');
    return badTokens.has(password) ? Promise.reject('Login authentication failed') : Promise.resolve(['irc', 443]);
  }
  disconnect() { return Promise.resolve(); }
  say(channel, text) { this.said.push(text); return Promise.resolve([channel, text]); }
}
const signedInAs = (c = clients.at(-1)) => (c.config.identity?.password ? `${c.config.identity.username} ${c.config.identity.password}` : 'nobody');
async function until(what, ok) {
  for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out: ${what}`);
}

let starts = 0;
const platforms = createPlatformStarter({
  starters: { twitch: () => { starts++; return startTwitch({ loadTmi: async () => ({ Client }) }); } },
  before: token.checkBotAccount,
  againMs: 40,
  choose: () => choosePlatforms('twitch', ['twitch'], () => null, { twitch: token.botAccountKey() }),
  log: { log() {}, warn() {}, error() {} },
});
after(async () => {
  await platforms.stop();
  globalThis.fetch = realFetch;
  Object.assign(console, real);
  rmSync(dir, { recursive: true, force: true });
});

test('the site not answering: the .env pair signs in as it always did, and the site is asked again soon', async () => {
  await platforms.reconcile();
  assert.equal(signedInAs(), 'envbot oauth:env-access-1');
  assert.equal(token.botLogin(), 'envbot');
  await until('a second ask', () => asks.length >= 2);
  assert.equal(starts, 1, 'the reader is not restarted for it');
});

test('nothing connected: the .env pair stays in use and is still renewed where it always was', async () => {
  site = { state: 'none' };
  await until('the answer', () => asks.length >= 3);
  await platforms.settled();
  const n = asks.length;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(asks.length, n, 'known now: no more asking between passes');
  assert.equal(starts, 1);
  assert.equal(await token.refreshAccessToken(), 'env-access-2');
  assert.equal(thirdParty.length, 1);
  assert.equal(asks.length, n, 'the site has no part in it');
  await twitchStatus();
  assert.deepEqual(helix.at(-1), { token: 'env-access-2', app: 'app-of-env-access-2' });
});

test('connected: the reader restarts once, signs in as the account, and a reply goes out as it', async () => {
  site = connected(1);
  await platforms.reconcile();
  await platforms.reconcile();
  assert.equal(starts, 2);
  assert.equal(signedInAs(), 'sitebot oauth:site-access-1');
  assert.equal(token.botLogin(), 'sitebot');
  assert.equal(asks.at(-1).auth, 'Bearer made-up-internal');
  await platforms.handle('twitch').sendMessage('hello chat');
  assert.deepEqual(clients.at(-1).said, ['hello chat']);
  await twitchStatus();
  assert.deepEqual(helix.at(-1), { token: 'site-access-1', app: 'app-of-site-access-1' }, 'the new token\'s own client id');
});

test('the account\'s own lines are a bot\'s; a viewer\'s are not', async () => {
  const say = clients.at(-1).listeners.get('chat') ?? clients.at(-1).listeners.get('message');
  say('#casey', { username: 'sitebot', 'display-name': 'SiteBot', 'user-id': '900', id: 'm1' }, 'hello from the bot', true);
  say('#casey', { username: 'robin', 'display-name': 'Robin', 'user-id': '901', id: 'm2' }, 'hello from a viewer', false);
  await until('both lines', () => chat.length === 2);
  assert.deepEqual(Object.fromEntries(chat.map((c) => [c.message, c.isBot])), { 'hello from the bot': true, 'hello from a viewer': false });
});

test('a token Helix refuses is named to the site by its hash, and the new one is used', async () => {
  badTokens = new Set(['site-access-1']);
  site = (b) => (b.rejected === sha('site-access-1') ? connected(2) : connected(1));
  assert.equal((await twitchStatus()).state, 'offline');
  assert.equal(helix.at(-1).token, 'site-access-2');
});

test('the account\'s token changes while a Helix request is out: the token that was sent is the one named as refused', async () => {
  // The poller sends token 1; before Twitch answers 401, another ask has already brought token 2.
  badTokens = new Set();
  site = connected(1);
  await token.checkBotAccount();
  badTokens = new Set(['site-access-1']);
  duringHelix = async () => { site = connected(2); await token.checkBotAccount(); };
  assert.equal((await twitchStatus()).state, 'offline');
  assert.equal(asks.at(-1).rejected, sha('site-access-1'), 'the good new token was named instead');
  assert.equal(helix.at(-1).token, 'site-access-2');
});

test('a login Twitch refuses: the next login asks for another token', async () => {
  // The site keeps handing out the refused token until it is told.
  badTokens = new Set(['site-access-2']);
  site = (b) => (b.rejected === sha('site-access-2') ? connected(3) : connected(2));
  const before = clients.length;
  // A reconnection of the account restarts the reader; its first login is refused.
  const again = '2026-12-21 13:00:00.000001+00';
  const answer = site;
  site = (b) => ({ ...answer(b), connectedAt: again });
  await platforms.reconcile();
  assert.equal(starts, 3);
  await until('the second login', () => clients.length >= before + 2);
  assert.equal(signedInAs(clients[before]), 'sitebot oauth:site-access-2');
  assert.equal(signedInAs(), 'sitebot oauth:site-access-3');
});

test('the site not answering later: the account stays in use', async () => {
  const answer = site;
  site = null;
  await platforms.reconcile();
  assert.equal(starts, 3);
  assert.equal(token.getAccessToken(), 'site-access-3');
  site = answer;
});

test('refused by Twitch for good: nobody is signed in, the .env pair is not used, and nothing loops', async () => {
  site = { state: 'refused', login: 'sitebot', connectedAt: '2026-12-21 14:00:00.000001+00' };
  await platforms.reconcile();
  assert.equal(starts, 4);
  assert.equal(signedInAs(), 'nobody');
  assert.equal(await token.refreshAccessToken(), null);
  const n = asks.length;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(asks.length, n);
  assert.equal(starts, 4);
  assert.equal(thirdParty.length, 1);
});

test('disconnected: one restart, back to the .env pair', async () => {
  site = { state: 'none' };
  await platforms.reconcile();
  await platforms.reconcile();
  assert.equal(starts, 5);
  assert.match(signedInAs(), /^envbot oauth:env-access-/);
  assert.equal(token.botAccountKey(), '');
});

test('no token in any line', () => {
  assert.ok(lines.some((l) => l.includes('connected in the Admin Panel')), 'the lines were read');
  for (const s of ['site-access', 'env-access', 'env-refresh', 'made-up-internal']) assert.ok(!lines.some((l) => l.includes(s)), s);
});
