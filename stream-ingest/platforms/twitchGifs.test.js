// A GIF posted in Twitch chat: the reader turns Twitch's `gifs` tag into the line's GIF map, keyed by
// the bracketed placeholder the text keeps, with Twitch's address exactly as given. Driven through the
// real startTwitch with a fake tmi.js handing it one chat line, as tmi.js does (tags already unescaped).
//
// Run: node --test platforms/twitchGifs.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.STREAM_API_URL = 'http://stream-api.test';
const { startTwitch, buildGifMap } = await import('./twitch.js');

const ID = 'joSNxeswxuc74Juo8X';
const URL1 = `https://media4.giphy.com/media/${ID}/giphy.gif?cid=ecf05e47a1b2c3d4&rid=giphy.gif&ct=g`;
// 34 characters, as Twitch's documented example.
const TEXT = '[Y A Y Yes GIF by Made Up Studio ]';

/** A fake tmi.js whose one client emits `lines` once connected. */
function fakeTmi(lines) {
  class Client {
    constructor() { this.listeners = new Map(); }
    on(ev, fn) { this.listeners.set(ev, fn); }
    removeListener(ev) { this.listeners.delete(ev); }
    removeAllListeners() { this.listeners.clear(); }
    connect() {
      setImmediate(() => { for (const [tags, msg] of lines) this.listeners.get('message')?.('#casey', tags, msg, false); });
      return Promise.resolve(['irc-ws.chat.twitch.tv', 443]);
    }
    disconnect() { return Promise.resolve(); }
    say() { return Promise.resolve(); }
  }
  return async () => ({ Client });
}

/** The normalized messages the real reader produces for `lines`. */
async function read(lines) {
  const got = [];
  const done = new Promise((resolve) => {
    startTwitch({
      channel: 'casey', loadTmi: fakeTmi(lines),
      onMessage: (m) => { got.push(m); if (got.length === lines.length) resolve(); },
    }).then((h) => done.then(() => h?.disconnect?.()));
  });
  await done;
  return got;
}

const tags = (gifs, extra = {}) => ({ 'display-name': 'Casey', username: 'casey', 'user-id': '4242', id: 'm-1', gifs, ...extra });

test('Twitch\'s documented example: the placeholder keys the exact address', async () => {
  assert.equal(TEXT.length, 34);
  const [m] = await read([[tags(`0-33|${ID}|${URL1}`), TEXT]]);
  assert.equal(m.message, TEXT, 'the text keeps the placeholder');
  assert.deepEqual(m.gifs, { [TEXT]: { id: ID, url: URL1 } });
});

test('the tag under the name `gif` is read too', async () => {
  const [m] = await read([[{ 'display-name': 'Casey', 'user-id': '4242', gif: `0-33|${ID}|${URL1}` }, TEXT]]);
  assert.deepEqual(m.gifs, { [TEXT]: { id: ID, url: URL1 } });
});

test('two GIFs in one tag are both kept, and a comma inside an address does not split it', () => {
  const second = '[Wave GIF]';
  const msg = `${TEXT} hi ${second}`;
  const url2 = 'https://i.giphy.com/media/abc123/giphy.webp?a=1,2';
  const map = buildGifMap({ gifs: `0-33|${ID}|${URL1},38-47|abc123|${url2}` }, msg);
  assert.deepEqual(map, { [TEXT]: { id: ID, url: URL1 }, [second]: { id: 'abc123', url: url2 } });
});

test('positions count code points: an emoji before the GIF does not skew the key', () => {
  const msg = `👋 ${TEXT}`;
  assert.deepEqual(buildGifMap({ gifs: `2-35|${ID}|${URL1}` }, msg), { [TEXT]: { id: ID, url: URL1 } });
});

test('an address outside the rule is dropped: another host, http, a port, a non-GIF path', () => {
  for (const bad of [
    `https://evil.example/media/${ID}/giphy.gif`,
    `http://media4.giphy.com/media/${ID}/giphy.gif`,
    `https://media4.giphy.com:8443/media/${ID}/giphy.gif`,
    `https://media4.giphy.com/media/${ID}/giphy.mp4`,
    `https://media4.giphy.com.evil.example/media/${ID}/giphy.gif`,
  ]) {
    assert.deepEqual(buildGifMap({ gifs: `0-33|${ID}|${bad}` }, TEXT), {}, bad);
  }
});

test('KLIPY\'s three media hosts pass the rule as GIPHY\'s do; a look-alike host, http, a port or a non-GIF path does not', () => {
  for (const host of ['static.klipy.com', 'static1.klipy.com', 'static2.klipy.com']) {
    for (const end of ['gif', 'webp']) {
      const url = `https://${host}/ii/935d7ab9/14/af/y6iepZM7.${end}`;
      assert.deepEqual(buildGifMap({ gifs: `0-33|8041071659142944|${url}` }, TEXT), { [TEXT]: { id: '8041071659142944', url } }, url);
    }
  }
  for (const bad of [
    'https://static3.klipy.com/ii/935d7ab9/14/af/y6iepZM7.gif',
    'https://klipy.com/ii/935d7ab9/14/af/y6iepZM7.gif',
    'https://static.klipy.com.evil.example/ii/935d7ab9/14/af/y6iepZM7.gif',
    'https://staticklipy.com/ii/935d7ab9/14/af/y6iepZM7.gif',
    'https://evil.example/static.klipy.com/y6iepZM7.gif',
    'http://static.klipy.com/ii/935d7ab9/14/af/y6iepZM7.gif',
    'https://static.klipy.com:8443/ii/935d7ab9/14/af/y6iepZM7.gif',
    ['https://user', 'static.klipy.com/ii/935d7ab9/14/af/y6iepZM7.gif'].join('@'), // a user name before the host
    'https://static.klipy.com/ii/935d7ab9/14/af/MCCBoQlZ.mp4',
  ]) {
    assert.deepEqual(buildGifMap({ gifs: `0-33|8041071659142944|${bad}` }, TEXT), {}, bad);
  }
});

test('a range that does not land on a bracketed placeholder, or past the text, is dropped', () => {
  assert.deepEqual(buildGifMap({ gifs: `1-33|${ID}|${URL1}` }, TEXT), {});
  assert.deepEqual(buildGifMap({ gifs: `0-90|${ID}|${URL1}` }, TEXT), {});
  assert.deepEqual(buildGifMap({ gifs: `0-33|bad id!|${URL1}` }, TEXT), {});
});

test('no tag: no map', async () => {
  const [m] = await read([[{ 'display-name': 'Casey', 'user-id': '4242' }, 'hello']]);
  assert.deepEqual(m.gifs, {});
});
