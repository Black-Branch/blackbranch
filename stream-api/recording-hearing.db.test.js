// recording-hearing.js against a REAL Postgres, a stub PeerTube and a fake ffmpeg (a script in a temp
// folder that plays a made-up programme sound, testlib/made-up-sound.js):
//   • a stream with a print, whose PeerTube piece's recording really begins 0.4375 s off what the
//     platform figure says, gets first_frame_at within 0.01 s, by 'sound', margin 0.05 — through the
//     public read when PeerTube is set but not signed in;
//   • nothing is heard while a stream is on;
//   • a recording whose sound is not in the print stores nothing and is tried three times, no more;
//   • a print sent again while a recording is heard: the result is not written, no try counted.
// PeerTube's HLS is a stub fetch (object storage on another host, one file read by byte ranges).
// Fixtures: stream ids starting 'rh211-', deleted before and after. Point it at a THROWAWAY database.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test recording-hearing.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const { createRecordingHearing } = require('./recording-hearing');
const { pack } = require('./sound-print');
const { printValues } = require('./testlib/made-up-sound');
const { STREAM_CLOCK } = require('./streamClock.generated.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const DAY = 86_400_000;

test('recording-hearing.js against real Postgres, a stub PeerTube and a fake ffmpeg', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearing-db-'));
  const lines = [];
  const log = { log: (s) => lines.push(s), warn: (s) => lines.push(s) };
  const clean = async () => {
    await pool.query(`DELETE FROM stream.recording_pieces WHERE stream_id LIKE 'rh211-%'`);
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id LIKE 'rh211-%'`);
  };

  // The platform's reported start R; the print begins 200 s before it; the recording's first frame
  // really lies 1.6875 s before R (the figure says 1.25).
  const R = Math.floor((Date.now() - 300 * DAY + Math.random() * DAY) / 1000) * 1000;
  const T0 = R / 1000 - 200;
  const TRUE_OFFSET = 200 - 1.6875; // first frame − print start, s: a whole number of samples
  const S = 1.433; // the recording's start time as the fake ffmpeg declares it
  assert.equal(STREAM_CLOCK.RECORDING_START.peertube.seconds, 1.25);
  const helper = path.join(__dirname, 'testlib', 'made-up-sound.js');
  const fake = (name, extra) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, `#!${process.execPath}
'use strict';
const fs = require('node:fs');
const { samples } = require(${JSON.stringify(helper)});
const a = process.argv.slice(2);
if (a[0] === '-version') { console.log('ffmpeg version made-up'); process.exit(0); }
const input = []; process.stdin.on('data', (d) => input.push(d));
process.stdin.on('end', () => {
  // The start ffmpeg declares for the recording (S).
  if (a.includes('null')) { process.stderr.write('Input #0, mov,mp4, from pipe:0:\\n  Duration: N/A, start: ${S}, bitrate: N/A\\n'); return; }
  fs.appendFileSync(${JSON.stringify(path.join(dir, name + '.log'))}, Buffer.concat(input).length + '\\n');
  const pos = Number(a[a.indexOf('-af') + 1].match(/start=([0-9.]+)/)[1]) - ${S};
  const start = Math.round((${TRUE_OFFSET} + pos) * 16000) + ${extra};
  process.stdout.write(Buffer.from(samples(start, 12 * 16000).buffer));
});
`, { mode: 0o755 });
    return p;
  };
  const right = fake('right', 0);
  const other = fake('other', 50_000_000);
  const calls = (name) => { try { return fs.readFileSync(path.join(dir, name + '.log'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

  // Object storage: a master playlist, one 1080p variant, one file read by byte ranges (init 1000
  // bytes, then 300 segments of 4 s, 100 bytes each).
  const bucket = (uuid) => `https://bucket.storage.example.test/streaming-playlists/hls/${uuid}`;
  const fetched = [];
  const fetch = async (url, opts) => {
    fetched.push(url);
    assert.equal(opts.redirect, 'error');
    const m = url.match(/hls\/([^/]+)\/(.+)$/);
    if (!m) return new Response('', { status: 404 });
    if (m[2] === 'x-master.m3u8') return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nx-1080-fragmented.m3u8\n', { status: 200 });
    if (m[2] === 'x-1080-fragmented.m3u8') {
      const lines = ['#EXTM3U', '#EXT-X-MAP:URI="x-1080-fragmented.mp4",BYTERANGE="1000@0"'];
      for (let i = 0; i < 300; i++) lines.push('#EXTINF:4.000000,', `#EXT-X-BYTERANGE:100@${1000 + i * 100}`, 'x-1080-fragmented.mp4');
      return new Response(lines.join('\n') + '\n#EXT-X-ENDLIST\n', { status: 200 });
    }
    const r = opts.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    if (m[2] === 'x-1080-fragmented.mp4' && r) return new Response(Buffer.alloc(Number(r[2]) - Number(r[1]) + 1), { status: 206 });
    return new Response('', { status: 404 });
  };

  const video = (uuid) => ({ duration: 1200, files: [], streamingPlaylists: [{ playlistUrl: `${bucket(uuid)}/x-master.m3u8` }] });
  const asked = { call: 0, readPublic: 0 };
  const signedOut = {
    origin: () => 'https://video.example.test',
    call: async () => { asked.call++; throw Object.assign(new Error('PeerTube is not connected'), { code: 'signed_out' }); },
    readPublic: async (p) => { asked.readPublic++; return { status: 200, body: video(decodeURIComponent(p.split('/').pop())) }; },
  };
  const signedIn = {
    origin: () => 'https://video.example.test',
    call: async (_m, p) => ({ status: 200, body: video(decodeURIComponent(p.split('/').pop())) }),
    readPublic: async () => { throw new Error('not expected'); },
  };
  const ownLive = async () => (await pool.query(`SELECT 1 FROM stream.sessions WHERE ended_at IS NULL AND stream_id LIKE 'rh211-%'`)).rowCount > 0;
  const piece = async (uuid) => (await pool.query(`SELECT * FROM stream.recording_pieces WHERE recording_id = $1`, [uuid])).rows[0];

  try {
    await clean();
    const values = printValues(0, 140_000); // 1400 s from T0
    for (const id of ['rh211-a', 'rh211-b', 'rh211-c']) {
      await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)`,
        [id, new Date(R - 60_000), new Date(R + 1300_000)]);
      await pool.query(`INSERT INTO stream.sound_prints (stream_id, rate, starts, counts, packed) VALUES ($1, 100, $2, $3, $4)`,
        [id, [T0], [values.length], pack(values)]);
      await pool.query(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present)
        VALUES ($1, 'peertube', $2, $3, 1200, true)`, [id, `${id}-uuid`, new Date(R)]);
    }

    await t.test('nothing is heard while a stream is on', async () => {
      await pool.query(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ('rh211-live', now())`);
      const h = createRecordingHearing({ pool, peertube: signedOut, log, ffmpeg: right, fetch });
      await h.hearStream('rh211-a');
      await pool.query(`DELETE FROM stream.sessions WHERE stream_id = 'rh211-live'`);
      const p = await piece('rh211-a-uuid');
      assert.equal(p.first_frame_at, null);
      assert.equal(p.hearing_tries, 0);
      assert.equal(calls('right'), 0);
    });

    await t.test('the piece is placed by its sound, through the public read when not signed in', async () => {
      const h = createRecordingHearing({ pool, peertube: signedOut, log, ffmpeg: right, fetch, isLive: ownLive });
      assert.deepEqual(await h.status(), { ffmpeg: true });
      assert.equal(h.available(), true);
      await h.hearStream('rh211-a');
      const p = await piece('rh211-a-uuid');
      assert.ok(p.first_frame_at, lines.join('\n'));
      const at = new Date(p.first_frame_at).getTime() / 1000;
      assert.ok(Math.abs(at - (T0 + TRUE_OFFSET)) < 0.01, `placed ${at - T0} s after the print's start, truly ${TRUE_OFFSET}`);
      assert.equal(p.first_frame_by, 'sound');
      assert.ok(Math.abs(p.first_frame_margin_s - 0.05) < 1e-6);
      assert.equal(p.hearing_tries, 0);
      assert.ok(asked.call >= 1 && asked.readPublic >= 1);
      assert.equal(calls('right'), 3);
      // ffmpeg was given the init section and only the few segments around each position.
      for (const n of fs.readFileSync(path.join(dir, 'right.log'), 'utf8').split('\n').filter(Boolean).map(Number)) {
        assert.ok(n > 1000 && n <= 1000 + 6 * 100, `${n} bytes`);
      }
      assert.ok(fetched.includes(`${bucket('rh211-a-uuid')}/x-master.m3u8`) && fetched.includes(`${bucket('rh211-a-uuid')}/x-1080-fragmented.m3u8`));
      // Placed: not heard again.
      await h.hearStream('rh211-a');
      assert.equal(calls('right'), 3);
    });

    await t.test('a recording not in the print stores nothing, three tries and no more', async () => {
      const h = createRecordingHearing({ pool, peertube: signedIn, log, ffmpeg: other, fetch, isLive: ownLive });
      for (let i = 1; i <= 3; i++) {
        await h.hearStream('rh211-b');
        const p = await piece('rh211-b-uuid');
        assert.equal(p.first_frame_at, null);
        assert.equal(p.hearing_tries, i);
      }
      assert.ok(lines.includes('[clock] hearing rh211-b-uuid: fewer than two positions heard clearly'), lines.join('\n'));
      const n = calls('other');
      await h.hearStream('rh211-b');
      assert.equal(calls('other'), n);
      assert.equal((await piece('rh211-b-uuid')).hearing_tries, 3);
    });

    await t.test('a print sent again while the recording is heard: nothing written, no try counted', async () => {
      const resend = {
        ...signedIn,
        call: async (m, p) => {
          await pool.query(`UPDATE stream.sound_prints SET received_at = received_at + interval '1 second' WHERE stream_id = 'rh211-c'`);
          return signedIn.call(m, p);
        },
      };
      const h = createRecordingHearing({ pool, peertube: resend, log, ffmpeg: right, fetch, isLive: ownLive });
      const before = calls('right');
      await h.hearStream('rh211-c');
      assert.equal(calls('right') - before, 3); // it was heard (and would have been placed)
      const p = await piece('rh211-c-uuid');
      assert.equal(p.first_frame_at, null);
      assert.equal(p.hearing_tries, 0);
    });
  } finally {
    await clean().catch(() => {});
    await pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
