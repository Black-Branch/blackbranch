// The sub flag a Twitch chat line carries (isMember), which decides whose own name color shows
// under "Subs and members" (web chatNameColor.ts): a `subscriber` badge, or the `founder` badge
// Twitch shows in its place for one of the channel's first subscribers. A VIP or a moderator
// without either is not a sub. Driven through the real startTwitch with a fake tmi.js (tags as
// tmi.js parses them: badges an object of name → version).
//
// Run: node --test platforms/twitchMember.test.js

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.STREAM_API_URL = 'http://stream-api.test';
const { startTwitch } = await import('./twitch.js');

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

const line = (badges, extra = {}) => [{ 'display-name': 'Robin', username: 'robin', 'user-id': '4243', id: `m-${Math.random()}`, badges, ...extra }, 'hello'];

test('a subscriber badge and a founder badge are both a sub; VIP, moderator and none are not', async () => {
  const [sub, founder, vip, mod, none] = await read([
    line({ subscriber: '3012' }),
    line({ founder: '0' }),
    line({ vip: '1' }),
    line({ moderator: '1' }),
    line(null),
  ]);
  assert.equal(sub.isMember, true);
  assert.equal(sub.tier, '3012', 'the badge version rides along as before');
  assert.equal(founder.isMember, true, 'a founder is a subscriber whose badge is the founder one');
  assert.equal(founder.tier, 'founder');
  assert.equal(vip.isMember, false);
  assert.equal(mod.isMember, false);
  assert.equal(none.isMember, false);
});
