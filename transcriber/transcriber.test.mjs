// The reference transcriber against a stand-in speech server and a stand-in site (two local HTTP
// servers): what the site receives while live, at the stream's end, and when the speech server fails.
// Run: node --test transcriber/   (CI runs it in the install job: install/transcriber.test.mjs)

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createSegmenter, createTranscriber, loadSettings, ffmpegArgs, RATE } from "./transcriber.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const servers = [];
after(() => { for (const s of servers) s.close(); });

/** A local server; `handle(req, body)` answers [status, json]. */
async function serve(handle) {
  const s = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const [status, json] = await handle(req, Buffer.concat(chunks));
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(json));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}`;
}

/** A stand-in site: its live state is `state`; what it was sent is kept. */
async function standInSite() {
  const site = { state: { live: false }, events: [], transcripts: [], auth: [] };
  site.url = await serve((req, body) => {
    if (req.method === "GET" && req.url === "/stream/current") return [200, site.state];
    site.auth.push(req.headers.authorization);
    if (req.url === "/captions/events") { site.events.push(...JSON.parse(body)); return [200, { ok: true }]; }
    if (req.url === "/recordings/subtitles") { site.transcripts.push(JSON.parse(body)); return [200, { recordings: [] }]; }
    return [404, {}];
  });
  return site;
}

/** A stand-in speech server: answers each request in turn from `answers` ([status, json]). */
async function standInSpeech(answers) {
  const speech = { calls: [] };
  speech.url = await serve((req, body) => {
    const text = body.toString("latin1");
    const field = (name) => new RegExp(`name="${name.replace(/[[\]]/g, "\\$&")}"\\r\\n\\r\\n([^\\r]*)`, "g");
    speech.calls.push({
      url: req.url, auth: req.headers.authorization,
      model: field("model").exec(text)?.[1], language: field("language").exec(text)?.[1],
      format: field("response_format").exec(text)?.[1],
      granularities: [...text.matchAll(field("timestamp_granularities[]"))].map((m) => m[1]),
      wav: text.includes("RIFF") && text.includes("WAVE"),
    });
    return answers.shift() ?? [200, { text: "" }];
  });
  return speech;
}

function setup(site, speech, key, keepDir = null) {
  const logs = [];
  const settings = {
    site: { api: site.url, token: "site-token-made-up-1234" },
    input: { device: "Made-up Mic", threshold: 0.015 },
    speech: { url: speech.url, model: "tiny-test", key, language: "en" },
  };
  const t = createTranscriber(settings, { log: (m) => logs.push(m), retryMs: 10, hbMs: 150, pollMs: 60_000, keepDir });
  return { t, logs, settings };
}

const stretch = (a, b) => ({ pcm: new Int16Array(Math.round((b - a) * RATE)), a, b });
const A = 1_800_000_000;

test("a stretch becomes one add per word and one settle, with the speech server's word times", async () => {
  const site = await standInSite();
  const speech = await standInSpeech([[200, {
    text: "Good evening, everyone.",
    words: [{ word: "Good", start: 0.1, end: 0.4 }, { word: "evening", start: 0.4, end: 0.9 }, { word: "everyone", start: 1.0, end: 1.6 }],
  }]]);
  const { t } = setup(site, speech);
  site.state = { live: true, streamId: "4242" };
  await t.poll();
  await t.heard(stretch(A, A + 2));
  await t.settled();
  const call = speech.calls[0];
  assert.equal(call.url, "/v1/audio/transcriptions");
  assert.deepEqual([call.model, call.language, call.format, call.wav], ["tiny-test", "en", "verbose_json", true]);
  assert.deepEqual(call.granularities, ["word", "segment"]);
  const adds = site.events.filter((e) => e.kind === "add");
  assert.deepEqual(adds.map((e) => [e.w, e.a, e.b, e.src]), [["Good", A + 0.1, A + 0.4, "mic"], ["evening,", A + 0.4, A + 0.9, "mic"], ["everyone.", A + 1.0, A + 1.6, "mic"]]);
  assert.equal(adds[0].after, undefined);
  assert.equal(adds[1].after, adds[0].id);
  assert.equal(adds[2].after, adds[1].id);
  const settle = site.events.find((e) => e.kind === "settle");
  assert.deepEqual(settle.ids, adds.map((e) => e.id));
  const seqs = site.events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y), "seq rises");
  assert.ok(site.events.every((e) => typeof e.t === "number" && e.seq > 0));
  assert.ok(adds.every((e) => String(e.id).length <= 32));
  assert.ok(site.auth.every((h) => h === "Bearer site-token-made-up-1234"));
});

test("whisper.cpp's answer: words under segments, each with its leading space, punctuation as pieces of its own", async () => {
  const site = await standInSite();
  // The shape whisper.cpp's server answered with on a real run (trimmed).
  const speech = await standInSpeech([[200, {
    text: " Good evening, everyone.\n",
    segments: [{ text: " Good evening, everyone.", start: 0, end: 1.6, words: [
      { word: " Good", start: 0.01, end: 0.3 }, { word: " evening", start: 0.3, end: 0.75 }, { word: ",", start: 0.95, end: 0.97 },
      { word: " everyone", start: 0.97, end: 1.56 }, { word: ".", start: 1.58, end: 1.58 }] }],
  }]]);
  const { t } = setup(site, speech);
  site.state = { live: true, streamId: 5 };
  await t.poll();
  await t.heard(stretch(A, A + 2));
  await t.settled();
  assert.deepEqual(site.events.filter((e) => e.kind === "add").map((e) => [e.w, e.a, e.b]),
    [["Good", A + 0.01, A + 0.3], ["evening,", A + 0.3, A + 0.97], ["everyone.", A + 0.97, A + 1.58]]);
});

test("without word times every word gets the stretch's start and end; while not live nothing is sent", async () => {
  const site = await standInSite();
  const speech = await standInSpeech([[200, { text: "Hello there." }]]);
  const { t } = setup(site, speech);
  await t.poll(); // not live
  await t.heard(stretch(A, A + 1));
  await t.settled();
  assert.equal(speech.calls.length, 0, "a stretch while not live is not even transcribed");
  assert.deepEqual(site.events, []);
  site.state = { live: true, streamId: 7 };
  await t.poll();
  await t.heard(stretch(A + 10, A + 11.5));
  await t.settled();
  assert.deepEqual(site.events.filter((e) => e.kind === "add").map((e) => [e.w, e.a, e.b]), [["Hello", A + 10, A + 11.5], ["there.", A + 10, A + 11.5]]);
});

test("a keep-alive goes at least every 5 s while live and silent", async () => {
  const site = await standInSite();
  const speech = await standInSpeech([]);
  const { t } = setup(site, speech);
  site.state = { live: true, streamId: 9 };
  t.start();
  try {
    await new Promise((r) => setTimeout(r, 1300));
  } finally { t.stop(); }
  await t.settled();
  const hbs = site.events.filter((e) => e.kind === "hb");
  assert.ok(hbs.length >= 4, `${hbs.length} keep-alives in 1.3 s with a 150 ms interval`);
  for (let i = 1; i < hbs.length; i++) assert.ok(hbs[i].t - hbs[i - 1].t < 5, "never 5 s without one");
});

test("the end of the stream sends off, then the whole transcript once, with the noted stream id and valid word starts", async () => {
  const site = await standInSite();
  const long = Array.from({ length: 30 }, (_, i) => ({ word: `word${i}`, start: i * 0.4, end: i * 0.4 + 0.3 }));
  const speech = await standInSpeech([
    [200, { text: "Good evening.", words: [{ word: "Good", start: 0.2, end: 0.5 }, { word: "evening", start: 0.6, end: 1.1 }] }],
    [200, { text: long.map((x) => x.word).join(" "), words: long }],
  ]);
  const { t } = setup(site, speech);
  site.state = { live: true, streamId: "1796873628" };
  await t.poll();
  await t.heard(stretch(A, A + 2));
  await t.heard(stretch(A + 5, A + 17));
  await t.settled();
  site.state = { live: false };
  await t.poll();
  await t.settled();
  assert.equal(site.events.at(-1).kind, "off");
  assert.equal(site.transcripts.length, 1);
  const tr = site.transcripts[0];
  assert.equal(tr.stream_id, 1796873628);
  assert.equal(tr.language, "en");
  assert.deepEqual(tr.cues[0], { a: A + 0.2, b: A + 1.1, speaker: null, text: "Good evening.", w: [0, 400] });
  assert.ok(tr.cues.length >= 3, "the long line is cut");
  assert.equal(tr.cues.slice(1).map((c) => c.text).join(" "), long.map((x) => x.word).join(" "), "no word lost in the cut");
  for (const c of tr.cues) {
    assert.ok([...c.text].length <= 84, `a cue of ${c.text.length} characters`);
    assert.ok(c.b >= c.a);
    assert.equal(c.w.length, c.text.split(/\s+/).length, "one start per word");
    let prev = 0;
    for (const x of c.w) { assert.ok(Number.isSafeInteger(x) && x >= prev && x <= (c.b - c.a) * 1000); prev = x; }
  }
  // Another poll while still not live sends nothing more.
  await t.poll();
  await t.settled();
  assert.equal(site.transcripts.length, 1);
});

test("a speech server error drops that stretch with one log line and the next is sent", async () => {
  const site = await standInSite();
  const speech = await standInSpeech([[500, { error: "boom" }], [200, { text: "Still here." }]]);
  const { t, logs } = setup(site, speech);
  site.state = { live: true, streamId: 11 };
  await t.poll();
  await t.heard(stretch(A, A + 1));
  await t.heard(stretch(A + 2, A + 3));
  await t.settled();
  assert.equal(logs.filter((l) => /speech server answered 500/.test(l)).length, 1);
  assert.deepEqual(site.events.filter((e) => e.kind === "add").map((e) => e.w), ["Still", "here."]);
});

test("the key is sent only when set, and neither the key nor the token is in any log line", async () => {
  const site = await standInSite();
  const speech = await standInSpeech([[200, { text: "One." }], [500, {}], [200, { text: "Two." }]]);
  const without = setup(site, speech);
  site.state = { live: true, streamId: 12 };
  await without.t.poll();
  await without.t.heard(stretch(A, A + 1));
  await without.t.settled();
  assert.equal(speech.calls[0].auth, undefined);
  const withKey = setup(site, speech, "sk-made-up-speech-key-5678");
  await withKey.t.poll();
  await withKey.t.heard(stretch(A + 2, A + 3));
  await withKey.t.heard(stretch(A + 4, A + 5));
  await withKey.t.settled();
  assert.equal(speech.calls[1].auth, "Bearer sk-made-up-speech-key-5678");
  assert.equal(speech.calls[2].auth, "Bearer sk-made-up-speech-key-5678");
  site.state = { live: false };
  await withKey.t.poll();
  await withKey.t.settled();
  const logs = [...without.logs, ...withKey.logs];
  assert.ok(logs.length >= 3, "something was logged");
  for (const l of logs) assert.ok(!l.includes("made-up-speech-key") && !l.includes("site-token-made-up"), l);
});

test("a failed transcript post is tried again", async () => {
  let fails = 2;
  const site = await standInSite();
  const real = site.url;
  site.url = await serve(async (req, body) => {
    if (req.url === "/recordings/subtitles" && fails-- > 0) return [503, {}];
    const r = await fetch(real + req.url, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : body });
    return [r.status, await r.json()];
  });
  const speech = await standInSpeech([[200, { text: "Hi." }]]);
  const { t } = setup(site, speech);
  site.state = { live: true, streamId: 13 };
  await t.poll();
  await t.heard(stretch(A, A + 1));
  await t.settled();
  site.state = { live: false };
  await t.poll();
  assert.equal(site.transcripts.length, 1);
});

test("loudness finds the speech: a lead-in, the trailing quiet left out, a long stretch cut at 15 s, a click ignored", () => {
  const got = [];
  const seg = createSegmenter({ onStretch: (s) => got.push(s) });
  const pcm = (seconds, amp) => {
    const b = Buffer.alloc(Math.round(seconds * RATE) * 2);
    for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin(i / 8)), i * 2);
    return b;
  };
  let at = A;
  const push = (b) => { at += b.length / 2 / RATE; seg.push(b, at); };
  push(pcm(1, 0)); push(pcm(2, 0.3)); push(pcm(2, 0));
  push(pcm(0.1, 0.3)); push(pcm(2, 0)); // a click: too short
  push(pcm(20, 0.3)); push(pcm(2, 0));
  assert.equal(got.length, 3);
  assert.ok(Math.abs(got[0].a - (A + 0.8)) < 0.03, `starts with the 0.2 s lead-in: ${got[0].a - A}`);
  assert.ok(Math.abs(got[0].b - (A + 3)) < 0.03, `ends where the sound ends: ${got[0].b - A}`);
  assert.equal(got[0].pcm.length, Math.round((got[0].b - got[0].a) * RATE));
  assert.ok(Math.abs(got[1].b - got[1].a - 15) < 0.03, "cut at 15 s");
  assert.ok(Math.abs(got[2].b - (A + 27.1)) < 0.03, `the rest follows: ${got[2].b - A}`);
});

test("the example settings load; ffmpeg reads each system's input kind", () => {
  const s = loadSettings(join(HERE, "transcriber.example.json"));
  assert.equal(s.speech.language, "en");
  assert.deepEqual(ffmpegArgs({ device: "Mic (USB)" }, "win32").slice(4, 8), ["-f", "dshow", "-i", "audio=Mic (USB)"]);
  assert.deepEqual(ffmpegArgs({ device: "1" }, "darwin").slice(4, 8), ["-f", "avfoundation", "-i", ":1"]);
  assert.deepEqual(ffmpegArgs({ device: "default" }, "linux").slice(4, 8), ["-f", "pulse", "-i", "default"]);
  assert.deepEqual(ffmpegArgs({ file: "talk.wav" }, "linux").slice(4, 7), ["-re", "-i", "talk.wav"]);
  assert.deepEqual(ffmpegArgs({ device: "x" }).slice(-7), ["-ac", "1", "-ar", "16000", "-f", "s16le", "-"]);
});

test("a stream that resumes under the same id, or a restart of the program while live, keeps the whole stream's transcript", async () => {
  const dir = mkdtempSync(join(tmpdir(), "transcriber-test-"));
  try {
    const site = await standInSite();
    const speech = await standInSpeech([[200, { text: "One." }], [200, { text: "Two." }], [200, { text: "Three." }]]);
    const { t } = setup(site, speech, undefined, dir);
    site.state = { live: true, streamId: "77" };
    await t.poll();
    await t.heard(stretch(A, A + 1));
    await t.settled();
    site.state = { live: false };
    await t.poll(); // the encoder dropped: the stream reads ended
    site.state = { live: true, streamId: "77" }; // resumed within the grace: the same stream
    await t.poll();
    await t.heard(stretch(A + 60, A + 61));
    await t.settled();
    // The program is restarted while live: a new process with the same keep folder.
    t.stop();
    const { t: t2 } = setup(site, speech, undefined, dir);
    await t2.poll();
    await t2.heard(stretch(A + 120, A + 121));
    site.state = { live: false };
    await t2.poll();
    await t2.settled();
    assert.deepEqual(site.transcripts.at(-1).cues.map((c) => c.text), ["One.", "Two.", "Three."]);
    assert.equal(site.transcripts.at(-1).stream_id, 77);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
