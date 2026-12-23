// recording-hearing.js without a database: the arithmetic on made-up sound (a known shift found within
// 0.01 s, a clip that is not in the print and a near-silent one refused, the median and margin rule),
// what a PeerTube answer may make ffmpeg open, and the ffmpeg runner against fake executables (its
// arguments exactly, no shell, the timeout, the output cap, a non-zero exit, one at a time).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const {
  createRecordingHearing, createFfmpegRunner, createFetcher, loadHls, bytesFor, levelCurve, audible, fit,
  positionsFor, decide, mediaOf, pickPlaylist, parseMedia, segmentsFor, clipArgs, decodeArgs,
} = require('./recording-hearing');
const { samples, printValues, RATE } = require('./testlib/made-up-sound');

// ── the arithmetic ──

test('a clip is found where it lies in the print, within 0.01 s', () => {
  const print = printValues(0, 5200); // 52 s, as the hearing's stretch
  for (const shift of [20.237, 7.5, 33.0912]) {
    const clip = samples(Math.round(shift * RATE), 12 * RATE);
    assert.ok(audible(clip));
    const r = fit(print, levelCurve(clip));
    assert.ok(Math.abs(r.lag / 100 - shift) < 0.01, `found ${r.lag / 100} for ${shift}`);
    assert.ok(r.z >= 7, `z ${r.z}`);
  }
});

test('a clip that is not in the print stands out too little to count', () => {
  const print = printValues(0, 5200);
  const clip = samples(90_000_000, 12 * RATE);
  const r = fit(print, levelCurve(clip));
  assert.ok(r.z < 7, `z ${r.z}`);
});

test('a near-silent clip is not used', () => {
  const quiet = samples(320_000, 12 * RATE).map((x) => x * 1e-4);
  assert.equal(audible(quiet), false);
  assert.equal(audible(new Float32Array(12 * RATE)), false);
});

test('placed only when two positions or more count and agree within 0.1 s', () => {
  assert.deepEqual(decide([{ first: 100.02, z: 9 }, { first: 100.0, z: 12 }, { first: 100.05, z: 8 }]), { at: 100.02, margin: 0.05 });
  const wide = decide([{ first: 100.0, z: 9 }, { first: 100.08, z: 9 }]);
  assert.ok(Math.abs(wide.at - 100.04) < 1e-9 && Math.abs(wide.margin - 0.08) < 1e-9);
  assert.deepEqual(decide([{ first: 100.0, z: 9 }, { first: 100.3, z: 9 }]), { reason: 'the positions disagree' });
  assert.deepEqual(decide([{ first: 100.0, z: 9 }, { first: 100.0, z: 6.9 }]), { reason: 'fewer than two positions heard clearly' });
  // A position that does not count does not make the others disagree.
  assert.deepEqual(decide([{ first: 100.0, z: 9 }, { first: 100.0, z: 8 }, { first: 140, z: 3 }]), { at: 100.0, margin: 0.05 });
});

test('positions at about 15, 50 and 85 % kept two minutes from either end; under 5 minutes none', () => {
  assert.deepEqual(positionsFor(1200), [180, 600, 1020]);
  assert.deepEqual(positionsFor(400), [120, 200, 268]);
  assert.deepEqual(positionsFor(299), []);
  assert.deepEqual(positionsFor(NaN), []);
});

// ── what ffmpeg may open ──

test('the media address: https, the video named, no sign-in, no local or numeric host', () => {
  const uuid = '1f0e2d3c-made-up-uuid';
  const pt = 'https://video.example.test';
  const at = (playlistUrl) => mediaOf({ streamingPlaylists: [{ playlistUrl }] }, pt, uuid);
  // Object storage on another host (as production's PeerTube serves it).
  assert.deepEqual(at(`https://bucket.storage.example.test/streaming-playlists/hls/${uuid}/x-master.m3u8`),
    { url: `https://bucket.storage.example.test/streaming-playlists/hls/${uuid}/x-master.m3u8`, hls: true, http: false });
  assert.ok('reason' in at(`http://bucket.storage.example.test/hls/${uuid}/m.m3u8`));
  assert.ok('reason' in at(`file:///etc/${uuid}`));
  assert.ok('reason' in at('https://bucket.storage.example.test/hls/another-video/m.m3u8'));
  assert.ok('reason' in at(`https://user:pw@bucket.storage.example.test/hls/${uuid}/m.m3u8`));
  for (const host of ['127.0.0.1', '192.0.2.3', '169.254.169.254', '[::1]', 'localhost', 'x.localhost']) {
    assert.ok('reason' in at(`https://${host}/hls/${uuid}/m.m3u8`), host);
  }
  // The PeerTube's own host is allowed whatever it is; an http PeerTube allows http.
  assert.deepEqual(mediaOf({ streamingPlaylists: [{ playlistUrl: `http://198.51.100.7:9000/hls/${uuid}/m.m3u8` }] }, 'http://198.51.100.7:9000', uuid),
    { url: `http://198.51.100.7:9000/hls/${uuid}/m.m3u8`, hls: true, http: true });
  // No playlist: the largest file.
  assert.equal(mediaOf({ streamingPlaylists: [], files: [
    { fileUrl: `${pt}/static/web-videos/${uuid}-480.mp4`, size: 10 },
    { fileUrl: `${pt}/static/web-videos/${uuid}-1080.mp4`, size: 99 },
  ] }, pt, uuid).url, `${pt}/static/web-videos/${uuid}-1080.mp4`);
  assert.equal(mediaOf({ files: [{ fileUrl: `${pt}/static/web-videos/${uuid}-1080.mp4` }] }, pt, uuid).hls, false);
  assert.ok('reason' in mediaOf({ streamingPlaylists: [], files: [] }, pt, uuid));
});

// ── PeerTube's HLS, read in Node ──

const UUID = '1f0e2d3c-made-up-uuid';
const BUCKET = `https://bucket.storage.example.test/streaming-playlists/hls/${UUID}`;

test('the master playlist: its audio rendition when it names one, else its first variant', () => {
  const master = `${BUCKET}/x-master.m3u8`;
  assert.equal(pickPlaylist([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,URI="x-0-fragmented.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="audio"',
    'x-1080-fragmented.m3u8',
  ].join('\n'), master), `${BUCKET}/x-0-fragmented.m3u8`);
  assert.equal(pickPlaylist([
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
    'x-1080-fragmented.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360',
    'x-360-fragmented.m3u8',
  ].join('\n'), master), `${BUCKET}/x-1080-fragmented.m3u8`);
  // Already a media playlist.
  assert.equal(pickPlaylist('#EXTM3U\n#EXTINF:4,\nseg.mp4\n', master), null);
});

test('a media playlist: byte ranges of one file, or whole files; the init section', () => {
  const base = `${BUCKET}/x-1080-fragmented.m3u8`;
  const ranged = parseMedia([
    '#EXTM3U', '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MAP:URI="x-1080-fragmented.mp4",BYTERANGE="1200@0"',
    '#EXTINF:4.000000,', '#EXT-X-BYTERANGE:500@1200', 'x-1080-fragmented.mp4',
    '#EXTINF:4.000000,', '#EXT-X-BYTERANGE:600', 'x-1080-fragmented.mp4',
    '#EXTINF:2.5,', '#EXT-X-BYTERANGE:700@2300', 'x-1080-fragmented.mp4',
    '#EXT-X-ENDLIST',
  ].join('\n'), base);
  assert.deepEqual(ranged.init, { url: `${BUCKET}/x-1080-fragmented.mp4`, range: [0, 1200] });
  assert.deepEqual(ranged.segments.map((s) => [s.t, s.d, s.range]), [[0, 4, [1200, 500]], [4, 4, [1700, 600]], [8, 2.5, [2300, 700]]]);
  // Contiguous ranges of one file are read as one.
  assert.deepEqual(segmentsFor(ranged.segments, 3), [{ url: `${BUCKET}/x-1080-fragmented.mp4`, range: [1200, 1800] }]);
  // [pos − 1, pos + 13] for pos 5 is 4..18: the first segment (0..4) is not needed.
  assert.deepEqual(segmentsFor(ranged.segments, 5), [{ url: `${BUCKET}/x-1080-fragmented.mp4`, range: [1700, 1300] }]);
  assert.deepEqual(segmentsFor(ranged.segments, 30), []);
  const whole = parseMedia([
    '#EXTM3U', '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:6,', 'seg-0.m4s', '#EXTINF:6,', 'seg-1.m4s', '#EXTINF:6,', 'seg-2.m4s', '#EXTINF:6,', 'seg-3.m4s',
  ].join('\n'), base);
  assert.deepEqual(whole.init, { url: `${BUCKET}/init.mp4`, range: null });
  // [pos − 1, pos + 13] for pos 13: 12..26 → segments starting 12 and 18.
  assert.deepEqual(segmentsFor(whole.segments, 13).map((s) => s.url), [`${BUCKET}/seg-2.m4s`, `${BUCKET}/seg-3.m4s`]);
});

/** A fetch answering from a map of address → bytes, honouring Range; records what was asked. */
function fakeFetch(files) {
  const asked = [];
  const fn = async (url, opts) => {
    asked.push({ url, range: opts.headers.range ?? null, redirect: opts.redirect });
    const body = files[url];
    if (body === undefined) return new Response('', { status: 404 });
    const buf = Buffer.from(body);
    const r = opts.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    if (r) return new Response(buf.subarray(Number(r[1]), Number(r[2]) + 1), { status: 206 });
    return new Response(buf, { status: 200 });
  };
  return { fn, asked };
}

test('every address read passes the rule: the playlists, the init section and each segment', async () => {
  const media = Buffer.alloc(3000, 7);
  const variant = (segUri) => [
    '#EXTM3U', '#EXT-X-MAP:URI="x-1080-fragmented.mp4",BYTERANGE="1200@0"',
    '#EXTINF:4,', '#EXT-X-BYTERANGE:500@1200', 'x-1080-fragmented.mp4',
    '#EXTINF:4,', '#EXT-X-BYTERANGE:600@1700', segUri,
  ].join('\n');
  const files = {
    [`${BUCKET}/x-master.m3u8`]: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nx-1080-fragmented.m3u8\n',
    [`${BUCKET}/x-1080-fragmented.m3u8`]: variant('x-1080-fragmented.mp4'),
    [`${BUCKET}/x-1080-fragmented.mp4`]: media,
  };
  const { fn, asked } = fakeFetch(files);
  const get = createFetcher({ fetch: fn, origin: 'https://video.example.test', uuid: UUID });
  const hls = await loadHls(`${BUCKET}/x-master.m3u8`, get);
  assert.equal(hls.init.length, 1200);
  const bytes = await bytesFor(hls, 1, get);
  assert.equal(bytes.length, 1200 + 1100);
  assert.ok(asked.every((a) => a.redirect === 'error'));
  assert.deepEqual(asked.map((a) => a.range), [null, null, 'bytes=0-1199', 'bytes=1200-2299']);

  // A segment on a numeric host is never fetched.
  for (const bad of [`https://127.0.0.1/hls/${UUID}/x.mp4`, 'https://bucket.storage.example.test/hls/other/x.mp4', `http://bucket.storage.example.test/hls/${UUID}/x.mp4`]) {
    files[`${BUCKET}/x-1080-fragmented.m3u8`] = variant(bad);
    const f = fakeFetch(files);
    const g = createFetcher({ fetch: f.fn, origin: 'https://video.example.test', uuid: UUID });
    const h = await loadHls(`${BUCKET}/x-master.m3u8`, g);
    await assert.rejects(bytesFor(h, 5, g), (e) => typeof e.reason === 'string');
    assert.ok(!f.asked.some((a) => a.url === new URL(bad).href), bad);
  }
  // A master playlist pointing its variant at a local host is refused before any read of it.
  files[`${BUCKET}/x-master.m3u8`] = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://localhost/x.m3u8\n';
  await assert.rejects(loadHls(`${BUCKET}/x-master.m3u8`, createFetcher({ fetch: fakeFetch(files).fn, origin: 'https://video.example.test', uuid: UUID })), /media address/);
  // A playlist past its cap, or an answer that is not the part asked for, is refused.
  const huge = fakeFetch({ [`${BUCKET}/x-master.m3u8`]: Buffer.alloc(5 * 1024 * 1024, 35) });
  await assert.rejects(loadHls(`${BUCKET}/x-master.m3u8`, createFetcher({ fetch: huge.fn, origin: 'https://video.example.test', uuid: UUID })), /larger/);
  const whole = async () => new Response(Buffer.alloc(10), { status: 200 });
  await assert.rejects(createFetcher({ fetch: whole, origin: 'https://video.example.test', uuid: UUID })(`${BUCKET}/a.mp4`, { range: [0, 5], cap: 100 }), /could not be read/);
});

test('ffmpeg decodes only its standard input, the mp4 family, 12 s from the start it declared', () => {
  assert.deepEqual(decodeArgs(1.433 + 4527), [
    '-nostdin', '-v', 'error', '-protocol_whitelist', 'pipe', '-format_whitelist', 'mov',
    '-f', 'mp4', '-copyts', '-i', 'pipe:0',
    '-map', '0:a:0', '-af', 'atrim=start=4528.433000:duration=12',
    '-vn', '-sn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-',
  ]);
});

// ── the ffmpeg runner ──

function fakeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearing-ffmpeg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (name, body) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, `#!${process.execPath}\n'use strict';\nconst fs = require('node:fs');\n${body}\n`, { mode: 0o755 });
    return p;
  };
  return { dir, make };
}

test('ffmpeg is run with exactly its arguments, without a shell; -version tells whether it is there', async (t) => {
  const { dir, make } = fakeDir(t);
  const argsFile = path.join(dir, 'args.json');
  const exe = make('ffmpeg', `
if (process.argv[2] === '-version') { console.log('ffmpeg version made-up'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
process.stdout.write(Buffer.from(new Float32Array([0.5, -0.25]).buffer));`);
  const runner = createFfmpegRunner({ path: exe });
  assert.equal(await runner.available(), true);
  const url = `https://media.example.test/static/web-videos/x.mp4?a=$(touch ${path.join(dir, 'pwned')});b`;
  const out = await runner.clip(url, 120, false);
  assert.deepEqual(Array.from(out), [0.5, -0.25]);
  assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, 'utf8')), [
    '-nostdin', '-v', 'error', '-protocol_whitelist', 'https,tls,tcp', '-format_whitelist', 'mov',
    '-ss', '120.000', '-t', '12', '-i', url,
    '-map', '0:a:0', '-vn', '-sn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-',
  ]);
  assert.equal(fs.existsSync(path.join(dir, 'pwned')), false);
  assert.ok(clipArgs(url, 1, true).includes('https,tls,tcp,http'));
  assert.equal(await createFfmpegRunner({ path: path.join(dir, 'missing') }).available(), false);
});

test('ffmpeg runs with an empty environment; the start it declares and the bytes it is given', async (t) => {
  const { dir, make } = fakeDir(t);
  const envFile = path.join(dir, 'env.json');
  const inFile = path.join(dir, 'in.bin');
  const exe = make('ffmpeg', `
if (process.argv[2] === '-version') { process.exit(0); }
fs.writeFileSync(${JSON.stringify(envFile)}, JSON.stringify(Object.keys(process.env).filter((k) => k !== 'PWD' && k !== 'SHLVL' && k !== '_')));
const parts = []; process.stdin.on('data', (d) => parts.push(d)); process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(inFile)}, Buffer.concat(parts));
  if (process.argv.includes('null')) { process.stderr.write('Input #0, mov,mp4,m4a,3gp,3g2,mj2, from pipe:0:\\n  Duration: N/A, start: 1.433000, bitrate: N/A\\n'); return; }
  process.stdout.write(Buffer.alloc(16));
});`);
  const runner = createFfmpegRunner({ path: exe });
  assert.equal(await runner.startOf(Buffer.from('init+first')), 1.433);
  assert.deepEqual(JSON.parse(fs.readFileSync(envFile, 'utf8')), []);
  assert.equal(fs.readFileSync(inFile, 'utf8'), 'init+first');
  assert.equal((await runner.decode(Buffer.from('init+segments'), 5)).length, 4);
  assert.equal(fs.readFileSync(inFile, 'utf8'), 'init+segments');
});

test('ffmpeg is killed at its timeout and past its output cap; a non-zero exit fails', async (t) => {
  const { make } = fakeDir(t);
  const slow = make('slow', 'setTimeout(() => {}, 30_000);');
  const t0 = Date.now();
  await assert.rejects(createFfmpegRunner({ path: slow, timeoutMs: 200 }).clip('https://m.example.test/x', 1, false), /timeout/);
  assert.ok(Date.now() - t0 < 10_000);
  const flood = make('flood', `const b = Buffer.alloc(65536); const go = () => { while (process.stdout.write(b)); process.stdout.once('drain', go); }; go();`);
  await assert.rejects(createFfmpegRunner({ path: flood, cap: 100_000 }).clip('https://m.example.test/x', 1, false), /cap/);
  const bad = make('bad', `process.stdout.write(Buffer.alloc(64)); process.exitCode = 3;`);
  await assert.rejects(createFfmpegRunner({ path: bad }).clip('https://m.example.test/x', 1, false), /ffmpeg failed/);
});

test('one ffmpeg at a time', async (t) => {
  const { dir, make } = fakeDir(t);
  const log = path.join(dir, 'log');
  const exe = make('ffmpeg', `
fs.appendFileSync(${JSON.stringify(log)}, 'start\\n');
setTimeout(() => { fs.appendFileSync(${JSON.stringify(log)}, 'end\\n'); process.stdout.write(Buffer.alloc(8)); }, 150);`);
  const runner = createFfmpegRunner({ path: exe });
  await Promise.all([1, 2, 3].map((p) => runner.clip('https://m.example.test/x', p, false)));
  assert.equal(fs.readFileSync(log, 'utf8'), 'start\nend\n'.repeat(3));
});

// ── the Doctor's route ──

test('GET /recordings/hearing answers whether ffmpeg is here, only with the secret', async (t) => {
  const { dir, make } = fakeDir(t);
  const found = make('ffmpeg', `if (process.argv[2] === '-version') { console.log('ffmpeg version made-up'); process.exit(0); }`);
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const requireSecret = (req, res, next) => (req.headers['x-test-secret'] === 'shh' ? next() : res.status(401).json({ error: 'unauthorized' }));
  const ask = async (exe, secret) => {
    const app = express();
    createRecordingHearing({ pool: {}, peertube: {}, ffmpeg: exe }).registerRoutes(app, { wrap, requireSecret });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/recordings/hearing`, { headers: secret ? { 'x-test-secret': secret } : {} });
      return { status: res.status, body: await res.json() };
    } finally { server.close(); }
  };
  assert.deepEqual(await ask(found, 'shh'), { status: 200, body: { ffmpeg: true } });
  assert.deepEqual(await ask(path.join(dir, 'missing'), 'shh'), { status: 200, body: { ffmpeg: false } });
  assert.equal((await ask(found, null)).status, 401);
});
