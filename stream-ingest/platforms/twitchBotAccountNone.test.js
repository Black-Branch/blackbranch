// An install with no Twitch pair in .env: anonymous until an account is connected on the site, and
// anonymous again once it is disconnected — also when the reader's own reconnect is what finds out.
//
// Run: node --test platforms/twitchBotAccountNone.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['TWITCH_BOT_USERNAME', 'TWITCH_OAUTH_TOKEN', 'TWITCH_REFRESH_TOKEN', 'WEB_INTERNAL_URL']) delete process.env[k];
process.env.STREAM_API_URL = 'http://stream-api.test';
const token = await import('../lib/twitchToken.js');

test('anonymous, connected, anonymous', async () => {
  let site = { state: 'none' };
  const urls = new Set();
  const lines = [];
  const realFetch = globalThis.fetch;
  const { log, warn } = console;
  console.log = console.warn = (...a) => { lines.push(a.join(' ')); };
  globalThis.fetch = async (url) => { urls.add(String(url)); return { ok: true, status: 200, json: async () => site }; };
  try {
    assert.equal(await token.checkBotAccount(), true);
    assert.equal(token.botLogin(), '');
    assert.equal(await token.twitchTokenProvider(), null);

    site = { state: 'connected', login: 'SiteBot', connectedAt: 'a', token: 'site-access-1' };
    await token.checkBotAccount();
    assert.deepEqual(await token.twitchTokenProvider(), { token: 'site-access-1', identity: { login: 'sitebot' } });

    site = { state: 'none' };
    assert.equal(await token.twitchTokenProvider(), null);
    assert.equal(token.getAccessToken(), null);

    // An answer nobody can read changes nothing.
    site = { state: 'connected', login: 'sitebot' };
    await token.checkBotAccount();
    assert.equal(token.botAccountKey(), '');
    assert.deepEqual([...urls], ['http://127.0.0.1:3000/api/internal/twitch-bot'], 'the default address, and nobody else is asked');
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(console, { log, warn });
  }
});
