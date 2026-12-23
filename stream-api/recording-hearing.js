// The hearing: a PeerTube recording placed on the stream's clock by its own sound (vault
// briefs/stream-timing-design-2026-12-18.md, "The print and the hearing"). A stream whose sound print
// is kept (stream.sound_prints, sound-print.js) gets each present PeerTube piece heard: twelve seconds
// of the recording at three positions are reduced to a level curve and laid over the print; where they
// fit is where the recording's first frame lies on the sender's clock. Two positions or more that fit
// clearly (z ≥ 7) and agree within 0.1 s place the piece: first_frame_at, first_frame_by 'sound',
// first_frame_margin_s (v211). Anything less stores nothing, counts one try (hearing_tries, at most 3)
// and logs one line `[clock] hearing <uuid>: <reason>`. Never while a stream is on; one at a time. A
// result is written only while the piece's reported start and the stream's print are still the ones it
// was heard against (a change in between wins).
//
// READING THE RECORDING. PeerTube's answer about the video names an HLS playlist
// (streamingPlaylists[0].playlistUrl) or, with no playlist, its files (the largest files[].fileUrl).
//   • HLS (every recording of a live): Node reads the playlists and fetches only the bytes a position
//     needs: the master playlist names an audio rendition (#EXT-X-MEDIA TYPE=AUDIO) or else its first
//     variant; that playlist's init section (#EXT-X-MAP) and the segments whose span overlaps
//     [pos − 1, pos + 13] (byte ranges of one file, or whole files), at most 64 MB a position. ffmpeg
//     only decodes what it is given on its standard input: init + those segments, its timestamps kept
//     (-copyts), and 12 s cut from S + pos, where S is the recording's start time as ffmpeg itself
//     declares it, read once per recording from init + the first segment. (ffmpeg's own HLS reading
//     was measured on 2026-12-18 to seek to the right byte and then read segment after segment without
//     writing a sample, on a 38 GB single-file recording.)
//   • Files only (not measured against a real recording): ffmpeg reads the file's address itself,
//     `-ss pos`.
// ffmpeg is looked for once (FFMPEG_PATH, else `ffmpeg` in a PATH folder), run by that absolute path
// with an EMPTY environment and no shell, `-version` first; without it nothing is ever tried. One
// ffmpeg at a time in the whole process, killed after 60 s or past its output cap. It may read only
// the mp4 family (-format_whitelist mov) and, on the HLS path, only its standard input
// (-protocol_whitelist pipe).
//
// WHAT MAY BE FETCHED. Every address read — the master playlist, the rendition or variant, the init
// section, every segment, a web-video file — passes ONE rule (allowedAddress), fetched with redirects
// refused, a timeout and a size cap (a playlist 4 MB). PeerTube with object storage serves from
// ANOTHER host (production: a storage bucket's), so a same-host rule would place nothing. The rule
// instead bounds what a wrong or hostile answer can make this server read:
//   • https only; http only when the PeerTube in the setting is itself http (a LAN install);
//   • no user name or password in the address;
//   • its path names the video's own uuid (PeerTube's and its storage's paths always do), so an
//     answer cannot point at an unrelated page of the same host;
//   • a host other than the PeerTube's own must be a name: not an IP literal and not localhost, so an
//     answer cannot aim at a loopback, private or link-local address by number. A name is not resolved
//     here: the PeerTube is the owner's, and this stops a mistaken answer, not a DNS owner who points a
//     public name at a private address. The PeerTube's own host is allowed whatever it is (it is where
//     the setting already sends requests).
//
// The arithmetic (measured on real recordings, envfit.py of the design): a level every 10 ms,
// 20·log10(1e-5 + rms) for the clip, the print's own 16 steps for the print; both first-differenced
// with the mean removed; correlated 'valid' (the print's stretch is 52 s around where the clock without
// a measurement expects the clip); the peak refined by a parabola; z = (peak − median) / std.
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const nodePath = require('node:path');
const { stretch } = require('./sound-print');
const { STREAM_CLOCK } = require('./streamClock.generated.js');

const SAMPLE_RATE = 16000;
/** Samples per level value: 10 ms. */
const HOP = 160;
const CLIP_S = 12;
/** Seconds of the print either side of where the clip is expected. */
const PAD_S = 20;
const Z_MIN = 7;
const AGREE_S = 0.1;
const MARGIN_MIN_S = 0.05;
const MAX_TRIES = 3;
const MIN_LENGTH_S = 300;
/** Positions keep this far from either end of the recording. */
const EDGE_S = 120;
/** A silent clip or a gap in the print moves the position this far, at most MOVES times in all. */
const MOVE_S = 60;
const MOVES = 3;
const SILENT_DB = -60;
const TIMEOUT_MS = 60_000;
const OUTPUT_CAP = CLIP_S * SAMPLE_RATE * 4 + 64 * 1024;
/** The most a playlist may be. */
const PLAYLIST_CAP = 4 * 1024 * 1024;
/** The most bytes fetched for one position (init section included). */
const POSITION_CAP = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
/** Segments overlapping [pos − BEFORE_S, pos + CLIP_S + AFTER_S] are fetched for a position. */
const BEFORE_S = 1;
const AFTER_S = 1;

// ── the pure parts ──

/** Level of each 10 ms of float samples, dB (20·log10(1e-5 + rms)). */
function levelCurve(samples) {
  const m = Math.floor(samples.length / HOP);
  const out = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let j = i * HOP; j < (i + 1) * HOP; j++) s += samples[j] * samples[j];
    out[i] = 20 * Math.log10(1e-5 + Math.sqrt(s / HOP));
  }
  return out;
}

/** First differences (the first 0), mean removed. */
function centredDiff(xs) {
  const n = xs.length;
  const d = new Float64Array(n);
  let sum = 0;
  for (let i = 1; i < n; i++) { d[i] = xs[i] - xs[i - 1]; sum += d[i]; }
  const mean = n ? sum / n : 0;
  for (let i = 0; i < n; i++) d[i] -= mean;
  return d;
}

/** True when at least half the clip's tenths of a second are above SILENT_DB. */
function audible(samples) {
  const tenth = SAMPLE_RATE / 10;
  const m = Math.floor(samples.length / tenth);
  if (!m) return false;
  let loud = 0;
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let j = i * tenth; j < (i + 1) * tenth; j++) s += samples[j] * samples[j];
    if (20 * Math.log10(1e-12 + Math.sqrt(s / tenth)) > SILENT_DB) loud++;
  }
  return loud * 2 >= m;
}

/**
 * Where the clip's level curve fits in the print's values: `lag` in values (10 ms each) from the
 * stretch's first value, refined by a parabola; `z` how far the peak stands out. Null when the clip
 * is not shorter than the print.
 * @param {ArrayLike<number>} printValues  the print's 16-step values
 * @param {ArrayLike<number>} clipLevel    levelCurve() of the clip
 */
function fit(printValues, clipLevel) {
  const a = centredDiff(Array.from(printValues));
  const b = centredDiff(clipLevel);
  const n = a.length - b.length + 1;
  if (b.length < 2 || n < 3) return null;
  const c = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = 0; i < b.length; i++) s += a[j + i] * b[i];
    c[j] = s;
  }
  let k = 0;
  for (let j = 1; j < n; j++) if (c[j] > c[k]) k = j;
  let f = 0;
  if (k > 0 && k < n - 1) {
    const y0 = c[k - 1]; const y1 = c[k]; const y2 = c[k + 1];
    const den = y0 - 2 * y1 + y2;
    if (den !== 0) f = (0.5 * (y0 - y2)) / den;
  }
  let mean = 0;
  for (let j = 0; j < n; j++) mean += c[j];
  mean /= n;
  let v = 0;
  for (let j = 0; j < n; j++) v += (c[j] - mean) ** 2;
  const std = Math.sqrt(v / n);
  const z = std > 0 ? (c[k] - median(Array.from(c))) / std : 0;
  return { lag: k + f, z };
}

function median(xs) {
  const s = [...xs].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The three positions (s) heard in a recording `length` s long; [] when it is too short. */
function positionsFor(length) {
  if (!(length >= MIN_LENGTH_S)) return [];
  const hi = length - EDGE_S - CLIP_S;
  return [0.15, 0.5, 0.85].map((p) => Math.round(Math.min(hi, Math.max(EDGE_S, p * length))));
}

/**
 * The verdict from each position's first frame and z: placed (`at` = their median, s epoch;
 * `margin` s) when at least two count (z ≥ Z_MIN) and their spread is within AGREE_S; else a reason.
 * @param {{ first: number, z: number }[]} heard
 */
function decide(heard) {
  const counted = heard.filter((h) => h.z >= Z_MIN).map((h) => h.first);
  if (counted.length < 2) return { reason: 'fewer than two positions heard clearly' };
  const spread = Math.max(...counted) - Math.min(...counted);
  if (spread > AGREE_S) return { reason: 'the positions disagree' };
  return { at: median(counted), margin: Math.max(MARGIN_MIN_S, spread) };
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The one rule for every address read (the header): the address, or a reason.
 * @param {string} raw
 * @param {string} origin  the PeerTube in the setting
 * @param {string} uuid    the video's
 * @returns {{ url: string } | { reason: string }}
 */
function allowedAddress(raw, origin, uuid) {
  let u; let o;
  try { u = new URL(raw); o = new URL(origin); } catch { return { reason: 'a media address is not an address' }; }
  const http = o.protocol === 'http:';
  if (!(u.protocol === 'https:' || (http && u.protocol === 'http:'))) return { reason: 'a media address is not https' };
  if (u.username || u.password) return { reason: 'a media address carries a sign-in' };
  if (!uuid || !u.pathname.includes(uuid)) return { reason: 'a media address does not name the video' };
  if (u.hostname !== o.hostname) {
    const h = u.hostname.toLowerCase();
    if (IPV4.test(h) || h.startsWith('[') || h === 'localhost' || h.endsWith('.localhost')) {
      return { reason: 'a media address is a local or numeric host' };
    }
  }
  return { url: u.href };
}

/**
 * The media of a PeerTube video answer: its HLS playlist, else its largest file; held to the rule.
 * @param {any} video   PeerTube's /api/v1/videos/{uuid} answer
 * @param {string} origin
 * @param {string} uuid
 * @returns {{ url: string, hls: boolean, http: boolean } | { reason: string }}
 */
function mediaOf(video, origin, uuid) {
  let raw = video?.streamingPlaylists?.[0]?.playlistUrl;
  const hls = typeof raw === 'string' && !!raw;
  if (!hls) {
    const files = Array.isArray(video?.files) ? video.files.filter((f) => typeof f?.fileUrl === 'string') : [];
    files.sort((x, y) => (Number(y.size) || 0) - (Number(x.size) || 0));
    raw = files[0]?.fileUrl;
  }
  if (typeof raw !== 'string' || !raw) return { reason: 'PeerTube gave no media address' };
  const ok = allowedAddress(raw, origin, uuid);
  if ('reason' in ok) return ok;
  return { url: ok.url, hls, http: new URL(origin).protocol === 'http:' };
}

const attr = (line, name) => {
  const m = line.match(new RegExp(`(?:^|[:,])${name}=("([^"]*)"|[^,]*)`));
  return m ? (m[2] ?? m[1]) : null;
};
/** "n[@o]" → [offset, length]; `next` is the offset when none is given. */
const byteRange = (s, next) => {
  const [n, o] = String(s).split('@');
  const len = Number(n);
  const off = o === undefined ? next : Number(o);
  return Number.isSafeInteger(len) && len > 0 && Number.isSafeInteger(off) && off >= 0 ? [off, len] : null;
};

/**
 * A master playlist → the address of the playlist to read: its audio rendition, else its first
 * variant. Null when `text` is itself a media playlist (it has segments).
 * @param {string} text
 * @param {string} base  the playlist's own address
 */
function pickPlaylist(text, base) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l.startsWith('#EXTINF:'))) return null;
  for (const l of lines) {
    if (l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI')) return new URL(attr(l, 'URI'), base).href;
  }
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const uri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
    if (uri) return new URL(uri, base).href;
  }
  throw Object.assign(new Error('no playlist'), { reason: 'the playlist names nothing to read' });
}

/**
 * A media playlist → its init section and segments: each { t, d, url, range } (t its start and d its
 * length in s, range [offset, length] or null for the whole file).
 * @param {string} text
 * @param {string} base
 */
function parseMedia(text, base) {
  let init = null;
  const segments = [];
  let t = 0; let d = null; let range = null;
  const ends = new Map(); // each file's last byte-range end, for a range given without its offset
  for (const raw of String(text).split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#EXT-X-MAP:')) {
      const uri = attr(l, 'URI');
      if (uri) {
        const url = new URL(uri, base).href;
        const br = attr(l, 'BYTERANGE');
        init = { url, range: br ? byteRange(br, 0) : null };
      }
    } else if (l.startsWith('#EXTINF:')) {
      d = parseFloat(l.slice(8));
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      range = l.slice(17);
    } else if (!l.startsWith('#')) {
      const url = new URL(l, base).href;
      let r = null;
      if (range !== null) {
        r = byteRange(range, ends.get(url) ?? 0);
        if (r) ends.set(url, r[0] + r[1]);
      }
      if (Number.isFinite(d) && d > 0 && (range === null || r)) segments.push({ t, d, url, range: r });
      if (Number.isFinite(d) && d > 0) t += d;
      d = null; range = null;
    }
  }
  return { init, segments };
}

/** The segments a clip at `pos` needs, contiguous byte ranges of one file joined into one read. */
function segmentsFor(segments, pos) {
  const out = [];
  for (const s of segments) {
    if (!(s.t + s.d > pos - BEFORE_S && s.t < pos + CLIP_S + AFTER_S)) continue;
    const last = out[out.length - 1];
    if (last && s.range && last.range && last.url === s.url && last.range[0] + last.range[1] === s.range[0]) {
      last.range = [last.range[0], last.range[1] + s.range[1]];
    } else out.push({ url: s.url, range: s.range && [...s.range] });
  }
  return out;
}

/** ffmpeg's arguments for a clip of a web-video file at its address (no HLS playlist). */
function clipArgs(url, pos, http) {
  return [
    '-nostdin', '-v', 'error',
    '-protocol_whitelist', http ? 'https,tls,tcp,http' : 'https,tls,tcp', '-format_whitelist', 'mov',
    '-ss', pos.toFixed(3), '-t', String(CLIP_S), '-i', url,
    '-map', '0:a:0', '-vn', '-sn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-',
  ];
}

/** ffmpeg's arguments for 12 s from `start` (its own timestamps) of the fragments on its input. */
function decodeArgs(start) {
  return [
    '-nostdin', '-v', 'error', '-protocol_whitelist', 'pipe', '-format_whitelist', 'mov',
    '-f', 'mp4', '-copyts', '-i', 'pipe:0',
    '-map', '0:a:0', '-af', `atrim=start=${start.toFixed(6)}:duration=${CLIP_S}`,
    '-vn', '-sn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-',
  ];
}

/** ffmpeg's arguments to declare the start time of the fragments on its input ("start: X"). */
const START_ARGS = [
  '-nostdin', '-hide_banner', '-protocol_whitelist', 'pipe', '-format_whitelist', 'mov',
  '-f', 'mp4', '-i', 'pipe:0', '-t', '0.01', '-f', 'null', '-',
];

// ── ffmpeg ──

/** The executable's absolute path: as given when absolute, else the first PATH folder holding it. */
function findExecutable(name, pathEnv) {
  if (nodePath.isAbsolute(name)) return name;
  for (const dir of String(pathEnv || '').split(nodePath.delimiter)) {
    if (!dir) continue;
    const p = nodePath.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* not here */ }
  }
  return null;
}

/**
 * @param {object} o
 * @param {string} [o.path]  the executable (FFMPEG_PATH, else `ffmpeg` in a PATH folder)
 * @param {number} [o.timeoutMs]
 * @param {number} [o.cap]  output bytes past which ffmpeg is killed
 */
function createFfmpegRunner({ path = process.env.FFMPEG_PATH || 'ffmpeg', timeoutMs = TIMEOUT_MS, cap = OUTPUT_CAP } = {}) {
  const exe = findExecutable(path, process.env.PATH);
  let found = null;
  let queue = Promise.resolve();
  const children = new Set();

  /** Runs `args` with `input` on its standard input; resolves { code, out, err, killed }. */
  function run(args, { limit, input = null }) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(exe, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], shell: false, env: {} });
      } catch {
        resolve({ code: -1, out: Buffer.alloc(0), err: '', killed: null }); return;
      }
      children.add(child);
      const parts = []; let size = 0; let killed = null; let err = '';
      const kill = (why) => { if (!killed) { killed = why; child.kill('SIGKILL'); } };
      const timer = setTimeout(() => kill('timeout'), timeoutMs);
      child.stdout.on('data', (d) => {
        size += d.length;
        if (size > limit) kill('cap'); else parts.push(d);
      });
      child.stderr.on('data', (d) => { if (err.length < 65536) err += d.toString('utf8'); });
      if (input) {
        child.stdin.on('error', () => { /* ffmpeg may stop reading once it has what it needs */ });
        child.stdin.end(input);
      }
      child.on('error', () => { /* the close event follows */ });
      child.on('close', (code) => {
        clearTimeout(timer);
        children.delete(child);
        resolve({ code, out: Buffer.concat(parts), err, killed });
      });
    });
  }

  const queued = (fn) => {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  };

  const samplesOf = (r) => {
    if (r.killed) throw new Error(`ffmpeg killed (${r.killed})`);
    if (r.code !== 0) throw new Error('ffmpeg failed');
    const n = Math.floor(r.out.length / 4);
    const buf = new ArrayBuffer(n * 4);
    new Uint8Array(buf).set(r.out.subarray(0, n * 4));
    return new Float32Array(buf);
  };

  /** True when the executable answers `-version`; asked once. */
  function available() {
    if (!found) found = exe ? run(['-version'], { limit: 1 << 20 }).then((r) => r.code === 0 && !r.killed) : Promise.resolve(false);
    return found;
  }

  return {
    available,
    /** 12 s of a file at its address from `pos`, mono 16 kHz float samples; throws when ffmpeg fails. */
    clip: (url, pos, http) => queued(async () => samplesOf(await run(clipArgs(url, pos, http), { limit: cap }))),
    /** 12 s from `start` (ffmpeg's own timestamps) of the fragments in `input`. */
    decode: (input, start) => queued(async () => samplesOf(await run(decodeArgs(start), { limit: cap, input }))),
    /** The start time ffmpeg declares for the fragments in `input`; null when it declares none. */
    startOf: (input) => queued(async () => {
      const r = await run(START_ARGS, { limit: 1 << 20, input });
      const m = !r.killed && r.err.match(/\bstart: (-?\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) : null;
    }),
    killAll() { for (const c of children) c.kill('SIGKILL'); },
  };
}

// ── the hearing ──

const refused = (reason) => Object.assign(new Error(reason), { reason });

/**
 * A reader of one recording's bytes: every address held to the rule, redirects refused, a timeout,
 * a size cap. `get(url, { range, cap })` → Buffer.
 */
function createFetcher({ fetch, origin, uuid }) {
  return async function get(raw, { range = null, cap }) {
    const ok = allowedAddress(raw, origin, uuid);
    if ('reason' in ok) throw refused(ok.reason);
    const headers = range ? { range: `bytes=${range[0]}-${range[0] + range[1] - 1}` } : {};
    const res = await fetch(ok.url, { headers, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.status !== (range ? 206 : 200)) {
      await res.body?.cancel?.().catch(() => {});
      throw refused('the recording could not be read');
    }
    const parts = []; let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > cap) throw refused('the recording is larger than expected');
      parts.push(Buffer.from(chunk));
    }
    return Buffer.concat(parts);
  };
}

/** The recording's HLS: its init section's bytes and its segments. */
async function loadHls(masterUrl, get) {
  const master = (await get(masterUrl, { cap: PLAYLIST_CAP })).toString('utf8');
  const chosen = pickPlaylist(master, masterUrl);
  const text = chosen ? (await get(chosen, { cap: PLAYLIST_CAP })).toString('utf8') : master;
  const { init, segments } = parseMedia(text, chosen || masterUrl);
  if (!segments.length) throw refused('the playlist names nothing to read');
  const initBytes = init ? await get(init.url, { range: init.range, cap: POSITION_CAP }) : Buffer.alloc(0);
  return { init: initBytes, segments };
}

/** Init + the bytes of the segments `pos` needs, within POSITION_CAP; null when none cover it. */
async function bytesFor(hls, pos, get) {
  const sel = segmentsFor(hls.segments, pos);
  if (!sel.length) return null;
  const parts = [hls.init];
  let left = POSITION_CAP - hls.init.length;
  for (const s of sel) {
    if (s.range && s.range[1] > left) throw refused('the recording is larger than expected');
    const b = await get(s.url, { range: s.range, cap: left });
    left -= b.length;
    parts.push(b);
  }
  return Buffer.concat(parts);
}

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {{ call: Function, readPublic: Function, origin: () => string }} o.peertube  peertube.js
 * @param {Pick<Console, 'log'|'warn'>} [o.log]
 * @param {string} [o.ffmpeg]  the executable (tests); default FFMPEG_PATH, else `ffmpeg`
 * @param {ReturnType<typeof createFfmpegRunner>} [o.runner]
 * @param {typeof fetch} [o.fetch]
 * @param {() => Promise<boolean>} [o.isLive]  whether a stream is on (tests: their own streams only)
 */
function createRecordingHearing({ pool, peertube, log = console, ffmpeg, runner, fetch = globalThis.fetch, isLive }) {
  const ff = runner || createFfmpegRunner(ffmpeg ? { path: ffmpeg } : {});
  let ffmpegFound = false;
  ff.available().then((v) => { ffmpegFound = v; }, () => {});
  let chain = Promise.resolve();
  let stopping = false;

  isLive ||= async () => (await pool.query('SELECT 1 FROM stream.sessions WHERE ended_at IS NULL LIMIT 1')).rowCount > 0;

  /** PeerTube's answer about the video: signed in when it can, else the public read. */
  async function video(uuid) {
    const path = `/api/v1/videos/${encodeURIComponent(uuid)}`;
    let r;
    try { r = await peertube.call('GET', path); } catch (e) {
      if (e?.code !== 'signed_out') throw e;
      r = await peertube.readPublic(path);
    }
    return r.status === 200 ? r.body : null;
  }

  /** `clip(pos)` → 12 s of samples, or null when the recording has nothing there. */
  async function openMedia(media, uuid) {
    if (!media.hls) return { clip: (pos) => ff.clip(media.url, pos, media.http) };
    const get = createFetcher({ fetch, origin: peertube.origin(), uuid });
    const hls = await loadHls(media.url, get);
    const s0 = hls.segments[0];
    const first = await get(s0.url, { range: s0.range, cap: POSITION_CAP - hls.init.length });
    const start = await ff.startOf(Buffer.concat([hls.init, first]));
    if (!Number.isFinite(start)) throw refused('ffmpeg declared no start for the recording');
    return {
      async clip(pos) {
        const bytes = await bytesFor(hls, pos, get);
        return bytes ? ff.decode(bytes, start + pos) : null;
      },
    };
  }

  /** One piece: { at, margin } or { reason }. */
  async function hearPiece(piece, print) {
    const v = await video(piece.recording_id);
    if (!v) return { reason: 'PeerTube did not give the video' };
    const length = Number(v.duration);
    const positions = positionsFor(length);
    if (!positions.length) return { reason: 'shorter than 5 minutes' };
    const media = mediaOf(v, peertube.origin(), piece.recording_id);
    if ('reason' in media) return media;
    let reader;
    try { reader = await openMedia(media, piece.recording_id); } catch (e) {
      return { reason: e?.reason || (/ffmpeg/.test(e?.message || '') ? 'ffmpeg failed' : 'the recording could not be read') };
    }
    const expected0 = STREAM_CLOCK.firstFrame({ platform: 'peertube', reportedStart: new Date(piece.reported_start_at).getTime() }) / 1000;
    const heard = [];
    let failed = null;
    for (const p of positions) {
      for (let m = 0; m < MOVES; m++) {
        if (stopping) return { reason: 'stopped' };
        const pos = p + m * MOVE_S;
        if (pos > length - EDGE_S - CLIP_S) break;
        const expected = expected0 + pos;
        const st = stretch(print, expected - PAD_S, expected + CLIP_S + PAD_S);
        if (!st) continue;
        let samples;
        try { samples = await reader.clip(pos); } catch (e) {
          failed = e?.reason || (/ffmpeg/.test(e?.message || '') ? 'ffmpeg failed' : 'the recording could not be read');
          break;
        }
        if (!samples || samples.length < (CLIP_S - 2) * SAMPLE_RATE || !audible(samples)) continue;
        const r = fit(st.values, levelCurve(samples));
        if (r) heard.push({ first: st.start + r.lag / 100 - pos, z: r.z });
        break;
      }
    }
    const d = decide(heard);
    if ('reason' in d && failed && heard.length < 2) return { reason: failed };
    return d;
  }

  async function run(streamId) {
    if (stopping || !(await ff.available())) return;
    if (await isLive()) return;
    const pieces = await pool.query(
      `SELECT rp.id, rp.stream_id, rp.recording_id, rp.reported_start_at, rp.reported_start_at::text AS reported_text
         FROM stream.recording_pieces rp
        WHERE rp.platform = 'peertube' AND rp.present AND rp.first_frame_at IS NULL AND rp.hearing_tries < $1
          AND rp.reported_start_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM stream.sound_prints sp WHERE sp.stream_id = rp.stream_id)
          AND ($2::text IS NULL OR rp.stream_id = $2)
        ORDER BY rp.id`, [MAX_TRIES, streamId ?? null]);
    for (const piece of pieces.rows) {
      if (stopping || (await isLive())) return;
      const pr = (await pool.query(
        'SELECT rate, starts, counts, packed, received_at::text AS received_text FROM stream.sound_prints WHERE stream_id = $1',
        [piece.stream_id])).rows[0];
      if (!pr) continue;
      const print = { rate: Number(pr.rate), starts: pr.starts.map(Number), counts: pr.counts.map(Number), packed: pr.packed };
      let d;
      try { d = await hearPiece(piece, print); } catch (e) {
        if (e?.code === 'signed_out' || /no PeerTube address/.test(e?.message || '')) {
          log.warn(`[clock] hearing ${piece.recording_id}: PeerTube is not set`);
          return;
        }
        d = { reason: 'PeerTube did not answer' };
      }
      if (stopping) return;
      // Written only while the piece's reported start and the stream's print are the ones heard.
      const same = `first_frame_at IS NULL AND reported_start_at = $2::timestamptz
        AND EXISTS (SELECT 1 FROM stream.sound_prints sp WHERE sp.stream_id = $3 AND sp.received_at = $4::timestamptz)`;
      const keys = [piece.id, piece.reported_text, piece.stream_id, pr.received_text];
      if ('at' in d) {
        await pool.query(
          `UPDATE stream.recording_pieces SET first_frame_at = $5, first_frame_by = 'sound', first_frame_margin_s = $6
            WHERE id = $1 AND ${same}`,
          [...keys, new Date(Math.round(d.at * 1000)), d.margin]);
        log.log(`[clock] hearing ${piece.recording_id}: placed by its sound`);
      } else {
        await pool.query(`UPDATE stream.recording_pieces SET hearing_tries = hearing_tries + 1 WHERE id = $1 AND ${same}`, keys);
        log.log(`[clock] hearing ${piece.recording_id}: ${d.reason}`);
      }
    }
  }

  /** Queued after any hearing in flight; never throws. */
  function enqueue(streamId) {
    const job = chain.then(() => run(streamId)).catch((e) => log.warn(`[clock] hearing failed: ${e.message}`));
    chain = job;
    return job;
  }

  return {
    /** The pieces of one stream (after its print is kept). */
    hearStream: (streamId) => enqueue(streamId),
    /** Every piece still to hear (after the clock's sweep). */
    sweep: () => enqueue(null),
    status: async () => ({ ffmpeg: await ff.available() }),
    available: () => ffmpegFound,
    /** GET /recordings/hearing (the Doctor's `recordings.heard`, by the secret): whether ffmpeg is here. */
    registerRoutes(app, { wrap, requireSecret }) {
      app.get('/recordings/hearing', requireSecret, wrap(async (_req, res) => {
        res.json({ ffmpeg: await ff.available() });
      }));
    },
    /** No new hearing; the ffmpeg in flight is killed; resolves when what runs has written. */
    stop() { stopping = true; ff.killAll(); return chain; },
  };
}

module.exports = {
  createRecordingHearing, createFfmpegRunner, createFetcher, loadHls, bytesFor,
  levelCurve, audible, fit, positionsFor, decide, mediaOf,
  pickPlaylist, parseMedia, segmentsFor, clipArgs, decodeArgs,
};
