#!/usr/bin/env node
// The reference transcriber: live subtitles and a past stream's transcript from your own speech model.
//
//   node transcriber.mjs                     run with transcriber.json beside this file
//   node transcriber.mjs --settings <file>   run with another settings file
//   node transcriber.mjs --list-inputs       the sound inputs ffmpeg can open on this computer
//
// It listens to one sound input through ffmpeg (16 kHz mono), finds speech by loudness, sends each
// stretch of speech to an OpenAI-style speech server (POST <url>/v1/audio/transcriptions), and talks
// to the site only through its published contract: GET /stream/current, POST /captions/events while
// live, POST /recordings/subtitles once after the stream. Node 20 or newer; no npm packages.
// README.md beside this file says how to set it up. The key and the token are never printed.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

export const RATE = 16_000;
const FRAME = 320; // 20 ms of samples
/** Loudness rules: a frame louder than `threshold` (RMS, full scale 1.0) is speech; a stretch ends
 *  after `hangS` of quiet or at `maxS`; one shorter than `minS` of loud frames is dropped. */
export const SPEECH = { threshold: 0.015, hangS: 0.8, maxS: 15, minS: 0.3, prerollS: 0.2 };
const MAX_LINE = 84; // a transcript line, in characters (the site's limit)
const MAX_WORD = 64; // a live word, in characters
const MAX_EVENTS = 200; // events in one post
/** Days a stream's kept lines stay on disk. */
const KEEP_DAYS = 14;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

// ── settings ────────────────────────────────────────────────────────────────────────────────────

/** The settings file read and checked; throws with the rule it breaks (never with a value). */
export function loadSettings(path) {
  let s;
  try { s = JSON.parse(readFileSync(path, "utf8")); } catch (e) { throw new Error(`cannot read ${path}: ${e.code ?? e.message}`, { cause: e }); }
  const bad = (what) => { throw new Error(`${path}: ${what}`); };
  if (!s || typeof s !== "object") bad("not a JSON object");
  if (!/^https?:\/\//.test(s.site?.api ?? "")) bad("site.api must be the site's api address (https://…)");
  if (typeof s.site.token !== "string" || !s.site.token) bad("site.token must be the captions token");
  const input = s.input ?? {};
  if (!(typeof input.device === "string" && input.device) === !(typeof input.file === "string" && input.file)) bad("input needs one of device (a sound input's name) or file");
  if (!/^https?:\/\//.test(s.speech?.url ?? "")) bad("speech.url must be the speech server's address (http://…)");
  if (typeof s.speech.model !== "string" || !s.speech.model) bad("speech.model must name the model");
  if (s.speech.key !== undefined && typeof s.speech.key !== "string") bad("speech.key must be text when set");
  const language = s.speech.language ?? "en";
  if (typeof language !== "string" || !LANGUAGE.test(language)) bad("speech.language must be a language code (en, de, pt-BR…)");
  const threshold = input.threshold ?? SPEECH.threshold;
  if (typeof threshold !== "number" || !(threshold > 0 && threshold < 1)) bad("input.threshold must be a number between 0 and 1");
  return {
    site: { api: s.site.api.replace(/\/+$/, ""), token: s.site.token },
    input: { device: input.device, file: input.file, threshold },
    speech: { url: s.speech.url.replace(/\/+$/, ""), model: s.speech.model, key: s.speech.key || undefined, language },
  };
}

// ── sound ───────────────────────────────────────────────────────────────────────────────────────

/** ffmpeg's arguments for the input, as 16 kHz mono 16-bit samples on stdout. */
export function ffmpegArgs(input, platform = process.platform) {
  const src = input.file ? ["-re", "-i", input.file]
    : platform === "win32" ? ["-f", "dshow", "-i", `audio=${input.device}`]
      : platform === "darwin" ? ["-f", "avfoundation", "-i", `:${input.device}`]
        : ["-f", "pulse", "-i", input.device];
  return ["-hide_banner", "-loglevel", "error", "-nostdin", ...src, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"];
}

/** ffmpeg's arguments that list the sound inputs. */
export function listArgs(platform = process.platform) {
  if (platform === "win32") return ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"];
  if (platform === "darwin") return ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""];
  return ["-hide_banner", "-sources", "pulse"];
}

/**
 * Cuts a stream of samples into stretches of speech by loudness. `push(buf, at)` takes raw s16le
 * bytes and, optionally, the wall-clock second they finished arriving (the clock follows it when
 * the sample count drifts more than half a second from it). Each finished stretch goes to
 * `onStretch({ pcm: Int16Array, a, b })`, a and b in seconds since 1970.
 */
export function createSegmenter({ onStretch, threshold = SPEECH.threshold, now = () => Date.now() / 1000 }) {
  const hangFrames = Math.round(SPEECH.hangS * RATE / FRAME);
  const maxFrames = Math.round(SPEECH.maxS * RATE / FRAME);
  const minLoud = Math.round(SPEECH.minS * RATE / FRAME);
  const preroll = Math.round(SPEECH.prerollS * RATE / FRAME);
  let t0 = null; // the wall-clock second of sample 0
  let n = 0; // samples seen
  let rest = Buffer.alloc(0);
  const before = []; // the last quiet frames, kept as a lead-in
  let frames = null; // the open stretch's frames
  let startN = 0, loud = 0, quiet = 0;

  function close() {
    const keep = frames.length - quiet; // the trailing quiet is not sent
    if (loud >= minLoud && keep > 0) {
      const pcm = new Int16Array(keep * FRAME);
      for (let i = 0; i < keep; i++) pcm.set(frames[i], i * FRAME);
      onStretch({ pcm, a: t0 + startN / RATE, b: t0 + (startN + keep * FRAME) / RATE });
    }
    frames = null;
  }

  function frame(f) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += (f[i] / 32768) ** 2;
    const isLoud = Math.sqrt(sum / f.length) >= threshold;
    if (!frames) {
      if (!isLoud) {
        before.push(f);
        if (before.length > preroll) before.shift();
      } else {
        frames = [...before.splice(0), f];
        startN = n - (frames.length - 1) * FRAME;
        loud = 1; quiet = 0;
      }
    } else {
      frames.push(f);
      if (isLoud) { loud++; quiet = 0; } else quiet++;
      if (quiet >= hangFrames || frames.length >= maxFrames) close();
    }
    n += FRAME;
  }

  return {
    push(buf, at = now()) {
      const all = rest.length ? Buffer.concat([rest, buf]) : buf;
      const whole = all.length - (all.length % (FRAME * 2));
      const arrived = all.length / 2 / RATE;
      if (t0 === null || Math.abs(t0 + n / RATE + arrived - at) > 0.5) t0 = at - arrived - n / RATE;
      for (let o = 0; o < whole; o += FRAME * 2) {
        const f = new Int16Array(FRAME);
        for (let i = 0; i < FRAME; i++) f[i] = all.readInt16LE(o + i * 2);
        frame(f);
      }
      rest = Buffer.from(all.subarray(whole));
    },
    /** The open stretch sent as it is (the input ended). */
    flush() { if (frames) close(); },
  };
}

/** 16-bit mono samples as a WAV file. */
export function wav(pcm) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ── speech ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The words of a speech server's answer with their times in seconds since 1970, for a stretch that
 * began at `a` and ended at `b`. Word times where the answer gives them, else each segment's times
 * for its words, else the stretch's own for every word. When the word list and the text have the
 * same number of words, the text's spelling is used (it carries the punctuation; OpenAI's word list
 * does not).
 */
export function wordsOf(answer, a, b) {
  const at = (x, fallback) => (Number.isFinite(x) ? Math.min(b, Math.max(a, a + x)) : fallback);
  const split = (s) => String(s ?? "").split(/\s+/).filter(Boolean);
  let words = [];
  const listed = Array.isArray(answer?.words) ? answer.words
    : Array.isArray(answer?.segments) && answer.segments.some((s) => Array.isArray(s.words)) ? answer.segments.flatMap((s) => s.words ?? []) : null;
  if (listed) {
    // Where the list's words carry their leading space (whisper.cpp, faster-whisper), a piece with
    // none belongs to the word before it (whisper.cpp lists "," and "." on their own).
    const raw = (x) => String(x.word ?? x.text ?? "");
    const spaced = listed.some((x) => /^\s/.test(raw(x)));
    for (const x of listed) {
      const w = raw(x).trim();
      if (!w) continue;
      const wa = at(Number(x.start), a);
      const wb = Math.max(wa, at(Number(x.end), b));
      const prev = words.at(-1);
      if (spaced && prev && !/^\s/.test(raw(x))) { prev.w += w; prev.b = Math.max(prev.b, wb); continue; }
      words.push({ w, a: wa, b: wb });
    }
  } else if (Array.isArray(answer?.segments) && answer.segments.length) {
    for (const s of answer.segments) {
      const sa = at(Number(s.start), a);
      const sb = Math.max(sa, at(Number(s.end), b));
      for (const w of split(s.text)) words.push({ w, a: sa, b: sb });
    }
  } else {
    words = split(answer?.text).map((w) => ({ w, a, b }));
  }
  const text = split(answer?.text);
  if (listed && text.length === words.length) words.forEach((x, i) => { x.w = text[i]; });
  return words.map((x) => ({ ...x, w: [...x.w].slice(0, MAX_WORD).join("") }));
}

/** One stretch sent to the speech server; the answer's words, or null after one log line. */
export async function transcribe(speech, stretch, { fetch = globalThis.fetch, log = console.log } = {}) {
  const form = new FormData();
  form.append("file", new Blob([wav(stretch.pcm)], { type: "audio/wav" }), "speech.wav");
  form.append("model", speech.model);
  form.append("language", speech.language);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  const headers = speech.key ? { Authorization: `Bearer ${speech.key}` } : {};
  try {
    const r = await fetch(`${speech.url}/v1/audio/transcriptions`, { method: "POST", body: form, headers, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) { log(`speech server answered ${r.status}; a stretch of ${(stretch.b - stretch.a).toFixed(1)} s is dropped`); return null; }
    return wordsOf(await r.json(), stretch.a, stretch.b);
  } catch (e) {
    log(`speech server not reached (${e.name}); a stretch of ${(stretch.b - stretch.a).toFixed(1)} s is dropped`);
    return null;
  }
}

// ── the transcript ──────────────────────────────────────────────────────────────────────────────

/** A spoken line's words cut into transcript cues of at most 84 characters, each with `w`: every
 *  word's start in whole ms after the cue's start, never decreasing, none past its end. */
export function cuesOf(words) {
  const cues = [];
  let cur = [];
  const emit = () => {
    if (!cur.length) return;
    const a = cur[0].a;
    const b = Math.max(a, ...cur.map((x) => x.b));
    const end = Math.floor((b - a) * 1000);
    let prev = 0;
    const w = cur.map((x) => (prev = Math.min(end, Math.max(prev, Math.round((x.a - a) * 1000)))));
    cues.push({ a, b, speaker: null, text: cur.map((x) => x.w).join(" "), w });
    cur = [];
  };
  for (const x of words) {
    const word = { ...x, w: [...x.w].slice(0, MAX_LINE).join("") };
    const len = cur.reduce((n, y) => n + [...y.w].length + 1, 0) + [...word.w].length;
    if (cur.length && len > MAX_LINE) emit();
    cur.push(word);
  }
  emit();
  return cues;
}

// ── the site ────────────────────────────────────────────────────────────────────────────────────

/**
 * The transcriber's state against the site: whether the stream is live and which one, the events
 * of each line while live, the keep-alive, and the transcript once the stream ends.
 */
export function createTranscriber(settings, {
  fetch = globalThis.fetch, log = console.log, now = () => Date.now() / 1000,
  pollMs = 15_000, hbMs = 4_000, retryMs = 30_000, retries = 4, keepDir = null,
} = {}) {
  const { site, speech } = settings;
  const auth = { Authorization: `Bearer ${site.token}`, "Content-Type": "application/json" };
  let seq = 0;
  let line = 0;
  const run = Math.floor(now()).toString(36);
  let live = null; // { streamId, lines: [[words]] } while live
  let lastPost = 0;
  let siteChain = Promise.resolve();
  let speechChain = Promise.resolve();
  let waiting = 0;
  const timers = [];

  // Each stream's finished lines are kept in `keepDir/<stream id>.jsonl` (one line of words per
  // line), so a stream that resumes under the same id, or a restart of this program while live,
  // carries on with what was heard before: the transcript posted at the end is always the whole
  // stream's (a second post replaces the first). Files older than KEEP_DAYS are removed at start.
  const keptFile = (id) => (keepDir && /^[0-9A-Za-z_-]{1,40}$/.test(id) ? join(keepDir, `${id}.jsonl`) : null);
  function keptLines(id) {
    const f = keptFile(id);
    if (!f) return [];
    try {
      return readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((x) => { try { return [JSON.parse(x)]; } catch { return []; } });
    } catch (e) { if (e.code !== "ENOENT") log(`the kept lines of stream ${id} could not be read (${e.code})`); return []; }
  }
  function keep(id, words) {
    const f = keptFile(id);
    if (!f) return;
    try { mkdirSync(keepDir, { recursive: true }); appendFileSync(f, `${JSON.stringify(words)}\n`); }
    catch (e) { log(`a line of stream ${id} could not be kept on disk (${e.code})`); }
  }
  if (keepDir) {
    try {
      for (const n of readdirSync(keepDir)) {
        const f = join(keepDir, n);
        if (n.endsWith(".jsonl") && statSync(f).mtimeMs < Date.now() - KEEP_DAYS * 86_400_000) rmSync(f, { force: true });
      }
    } catch (e) { if (e.code !== "ENOENT") log(`old kept lines could not be removed (${e.code})`); }
  }

  /** Posts in order, one after another; a failed post is one log line. */
  function post(events) {
    siteChain = siteChain.then(async () => {
      for (let i = 0; i < events.length; i += MAX_EVENTS) {
        const t = now();
        const body = events.slice(i, i + MAX_EVENTS).map((e) => ({ seq: ++seq, t, ...e }));
        try {
          const r = await fetch(`${site.api}/captions/events`, { method: "POST", headers: auth, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
          if (!r.ok) log(`site answered ${r.status} to the subtitles (${r.status === 401 ? "the token is wrong" : r.status === 404 ? "is Live subtitles switched on?" : "events dropped"})`);
        } catch (e) { log(`site not reached with the subtitles (${e.name})`); }
      }
    });
    lastPost = now();
    return siteChain;
  }

  /** The finished transcript, posted once; a failed post is tried again a few times. */
  async function sendTranscript(streamId, lines) {
    const cues = lines.flatMap(cuesOf);
    if (!cues.length) { log(`stream ${streamId} ended with nothing heard; no transcript sent`); return; }
    const body = JSON.stringify({ stream_id: Number(streamId), language: speech.language, cues });
    for (let i = 1; i <= retries; i++) {
      try {
        const r = await fetch(`${site.api}/recordings/subtitles`, { method: "POST", headers: auth, body, signal: AbortSignal.timeout(120_000) });
        if (r.ok) { log(`transcript of stream ${streamId} sent: ${cues.length} lines`); return; }
        log(`site answered ${r.status} to the transcript of stream ${streamId} (try ${i} of ${retries})`);
        if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) break;
      } catch (e) { log(`site not reached with the transcript of stream ${streamId} (${e.name}, try ${i} of ${retries})`); }
      if (i < retries) await new Promise((res) => setTimeout(res, retryMs));
    }
    log(`the transcript of stream ${streamId} was not sent`);
  }

  /** Reads /stream/current and acts on an edge. A failed read changes nothing. */
  async function poll() {
    let cur;
    try {
      const r = await fetch(`${site.api}/stream/current`, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(String(r.status));
      cur = await r.json();
    } catch (e) { log(`site not reached for the stream's state (${e.message})`); return; }
    const id = cur?.live === true && cur.streamId != null ? String(cur.streamId) : null;
    if (live && live.streamId !== id) {
      const ended = live;
      live = null;
      if (!id) await post([{ kind: "off" }]);
      log(`stream ${ended.streamId} ended`);
      await sendTranscript(ended.streamId, ended.lines);
    }
    if (id && !live) {
      live = { streamId: id, lines: keptLines(id) };
      log(`stream ${id} is live: subtitles on${live.lines.length ? ` (carrying on from ${live.lines.length} lines heard before)` : ""}`);
      await post([{ kind: "hb" }]);
    }
  }

  /** A stretch of speech: transcribed while live, its line posted and kept for the transcript. */
  function heard(stretch) {
    if (!live) return Promise.resolve();
    if (waiting >= 4) { log("the speech server is behind; a stretch is dropped"); return Promise.resolve(); }
    waiting++;
    const p = speechChain.then(async () => {
      try {
        const words = await transcribe(speech, stretch, { fetch, log });
        if (!words?.length || !live) return;
        live.lines.push(words);
        keep(live.streamId, words);
        const tag = `${run}-${++line}`;
        const ids = words.map((_, i) => `${tag}-${i}`);
        const events = words.map((x, i) => ({ kind: "add", src: "mic", id: ids[i], w: x.w, a: x.a, b: x.b, ...(i ? { after: ids[i - 1] } : {}) }));
        for (let i = 0; i < ids.length; i += MAX_EVENTS) events.push({ kind: "settle", src: "mic", ids: ids.slice(i, i + MAX_EVENTS) });
        await post(events);
      } finally { waiting--; }
    });
    speechChain = p;
    return p;
  }

  return {
    poll,
    heard,
    get live() { return live?.streamId ?? null; },
    /** Polls and keeps the subtitles alive until stop(). */
    start() {
      poll();
      timers.push(setInterval(poll, pollMs));
      timers.push(setInterval(() => { if (live && now() - lastPost >= hbMs / 1000) post([{ kind: "hb" }]); }, Math.min(500, hbMs / 3)));
    },
    stop() { for (const t of timers) clearInterval(t); timers.length = 0; },
    /** Everything sent so far has been answered. */
    async settled() { await speechChain; await siteChain; },
  };
}

// ── the program ─────────────────────────────────────────────────────────────────────────────────

/** ffmpeg on the input, its samples into the segmenter; started again 5 s after a device input ends. */
function listen(settings, onStretch, log) {
  const seg = createSegmenter({ onStretch, threshold: settings.input.threshold });
  const ff = spawn("ffmpeg", ffmpegArgs(settings.input), { stdio: ["ignore", "pipe", "pipe"] });
  ff.stdout.on("data", (b) => seg.push(b));
  ff.stderr.on("data", (b) => log(`ffmpeg: ${String(b).trim()}`));
  ff.on("error", (e) => log(`ffmpeg could not start (${e.code}): is it installed?`));
  ff.on("close", (code) => {
    seg.flush();
    if (settings.input.file) { log(`the file has been played (ffmpeg ${code})`); return; }
    log(`the sound input stopped (ffmpeg ${code}); trying again in 5 s`);
    setTimeout(() => listen(settings, onStretch, log), 5_000);
  });
}

async function main(argv) {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) { console.error(`Node 20 or newer is needed (this is ${process.versions.node})`); return 1; }
  if (argv.includes("--list-inputs")) {
    const ff = spawn("ffmpeg", listArgs(), { stdio: "inherit" });
    ff.on("error", (e) => console.error(`ffmpeg could not start (${e.code}): is it installed?`));
    return new Promise((res) => ff.on("close", () => res(0)));
  }
  const at = argv.indexOf("--settings");
  const path = at >= 0 ? argv[at + 1] : join(dirname(fileURLToPath(import.meta.url)), "transcriber.json");
  let settings;
  try { settings = loadSettings(path); } catch (e) { console.error(e.message); return 1; }
  const log = (m) => console.log(`${new Date().toISOString()} ${m}`);
  const t = createTranscriber(settings, { log, keepDir: join(dirname(path), "transcripts") });
  log(`listening to ${settings.input.file ? `the file ${settings.input.file}` : `the input "${settings.input.device}"`}; speech server ${settings.speech.url}, model ${settings.speech.model}${settings.speech.key ? ", with a key" : ""}; site ${settings.site.api}`);
  t.start();
  listen(settings, (s) => t.heard(s), log);
  return new Promise(() => {}); // runs until stopped
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((code) => { if (code) process.exit(code); });
}
