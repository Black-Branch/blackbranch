// keepalive-drain.js, on a real HTTP server and a real keep-alive client:
//   • a paid read-aloud kept by the stop plays while the listener is still open — the rig page
//     fetches its clip from this server over HTTP, so a closed listener would silence it;
//   • after that, a request answered after the drain began ends its socket, so a client that goes on
//     sending (stream-ingest posts every few seconds over one reused connection) cannot hold
//     server.close() open.
// Run: node --test keepalive-drain.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { drainStart } = require('./keepalive-drain');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'keepalive-drain-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
process.env.TTS_TMP_DIR = TMP;
process.env.ELEVENLABS_VOICE_CASUAL = 'voice-one-id';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noSpeech = { stop: async () => {}, playPaid: async () => {} };

function serve(tts) {
  const server = http.createServer((req, res) => {
    const ms = Number(new URL(req.url, 'http://x').searchParams.get('ms') || 0);
    setTimeout(() => res.end('ok'), ms);
  });
  const begin = tts ? drainStart(server, tts) : null;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, begin, port: server.address().port })));
}

function client(port) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = (ms) => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: `/?ms=${ms}`, agent }, (r) => {
      r.resume();
      r.on('end', () => resolve(r.headers.connection));
    }).on('error', (e) => resolve(e.code));
  });
  return { get, agent };
}

/** A client that keeps sending every 200 ms while one request is in flight across the close. */
async function drainWithBusyClient({ drain }) {
  const { server, begin, port } = await serve(drain ? noSpeech : null);
  const c = client(port);
  const answers = [];
  const first = c.get(300);
  await sleep(50);
  const t0 = Date.now();
  const closing = drain ? (await begin()).closed : new Promise((resolve) => server.close(resolve));
  const closed = closing.then(() => Date.now() - t0);
  server.closeIdleConnections();
  answers.push(await first);
  let sending = true;
  const loop = (async () => { while (sending) { answers.push(await c.get(0)); await sleep(200); } })();
  const tookMs = await Promise.race([closed, sleep(3000).then(() => null)]);
  sending = false;
  await loop;
  c.agent.destroy();
  server.closeAllConnections();
  await closed;
  return { tookMs, answers };
}

test('without the drain (the cause): a reused keep-alive socket holds the closed server open', async () => {
  const { tookMs, answers } = await drainWithBusyClient({ drain: false });
  assert.equal(tookMs, null, 'premise: Node serves a reused keep-alive socket after server.close()');
  assert.ok(answers.length > 3 && answers.every((a) => a === 'keep-alive'), `answers: ${answers}`);
});

test('with the drain: the in-flight answer is Connection: close, the next send is refused, and the server closes at once', async () => {
  const { tookMs, answers } = await drainWithBusyClient({ drain: true });
  assert.equal(answers[0], 'close', 'the answer in flight at the close ends its socket');
  assert.equal(answers[1], 'ECONNREFUSED', 'the client\'s next send needs a new connection, which the closed server refuses');
  assert.ok(tookMs !== null && tookMs < 1000, `server.close() settled in ${tookMs} ms`);
});

test('before the drain, answers stay keep-alive', async () => {
  const { server, port } = await serve(noSpeech);
  const c = client(port);
  assert.equal(await c.get(0), 'keep-alive');
  assert.equal(await c.get(0), 'keep-alive');
  c.agent.destroy();
  await new Promise((r) => server.close(r));
});

test('a paid read-aloud kept by the stop is played while the listener is open: its clip is fetched over HTTP, as the rig page does', async () => {
  delete require.cache[require.resolve('./tts')];
  const tts = require('./tts');
  const { begin, port } = await serve(tts);
  // The player stands in for the rig page: it fetches the clip from this server and ends when the
  // answer has come (or failed).
  const heard = [];
  const play = (file) => {
    const line = fs.readFileSync(file, 'utf8');
    const done = fetch(`http://127.0.0.1:${port}/?ms=${line === 'a bot line' ? 200 : 0}`, { headers: { connection: 'close' } })
      .then((r) => r.text().then((t) => heard.push(`${line}: ${t}`)), (e) => heard.push(`${line}: ${e.cause?.code || e.message}`));
    return { done, kill: () => {} };
  };
  const deps = { synth: async (text) => Buffer.from(text), play, obs: { setSpeaking: () => {} }, which: () => 'rig' };
  tts.speak({ text: 'a bot line' }, deps);
  await sleep(20); // the bot line is playing
  assert.equal(await tts.speakPaid('a paid line', { spendId: 'spend-p', deps }), true, 'premise: the buyer was told it was spoken');

  const { closed } = await begin(); // the drain: stop, play the kept paid line, then close
  await closed;
  assert.deepEqual(heard, ['a bot line: ok', 'a paid line: ok'], 'the paid line\'s clip was fetched before the listener closed');
});
