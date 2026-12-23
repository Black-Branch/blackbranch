// peertube.js against a fake PeerTube (a local HTTP server speaking the v9 API's shapes) and a REAL
// Postgres, through the pg driver:
//   • connect signs in with the password grant and stores the client and the tokens, encrypted;
//     the password is nowhere in the row;
//   • an expired access token is refreshed, and the refresh token PeerTube rotates is the one kept;
//   • a refused refresh signs the link out with ONE alarm, and every later call refuses;
//   • the sweep writes a piece for a published replay that overlaps a stream, ignores a replay
//     overlapping no stream and one not yet published, restricts embeds to the site's domain, is
//     idempotent, and marks a replay PeerTube answers 404 for as not present;
//   • public and unlisted replays are placed and kept, private and internal ones are not; with
//     `platform.peertube.restrictEmbeds` off, no embed-privacy request is made at all;
//   • a piece keeps PeerTube's session start and end as its reported start and end (v201), and is
//     unsure when the replay's length does not add up to them; YouTube pieces are not this sweep's
//     (stream-clock.db.test.js);
//   • the status route's check reads all of it.
// Fixtures: stream ids starting 'pt200-' and the one 'peertube' credentials row, deleted before and
// after. Point it at a THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test peertube.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { createPeerTube, SignedOut } = require('./peertube');
const { decryptSecret } = require('./instance-config');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const quiet = { log() {}, warn() {}, error() {} };
const HOUR = 3_600_000;
const PASSWORD = 'correct-horse-made-up';

/** A fake PeerTube: one account (casey), one channel, lives and replays the test sets. */
function fakePeerTube() {
  const st = {
    tokenN: 1, access: new Set(), refresh: new Set(), refuseRefresh: false, refreshes: 0, refreshDelayMs: 0,
    lives: [], sessions: {}, videos: {}, embed: {}, embedPuts: [], embedDelayMs: 0, embedFail: new Set(), embedHang: new Set(), videoDelayMs: 0,
    log: [], chapters: {},
  };
  // Every token issued stays valid until it is spent (a refresh) or the test revokes them all.
  const issue = () => {
    const access = `access-${st.tokenN}`, refresh = `refresh-${st.tokenN}`;
    st.tokenN += 1;
    st.access.add(access); st.refresh.add(refresh);
    return { token_type: 'Bearer', access_token: access, refresh_token: refresh, expires_in: 14399, refresh_token_expires_in: 1209600 };
  };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      st.log.push({ path: req.url, auth: req.headers.authorization ?? null, body: raw });
      const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
      const u = new URL(req.url, 'http://x');
      const p = u.pathname;
      if (p === '/api/v1/config') return send(200, { serverVersion: '9.0.0' });
      if (p === '/api/v1/oauth-clients/local') return send(200, { client_id: 'client-made-up', client_secret: 'client-secret-made-up' });
      if (p === '/api/v1/users/token') {
        const f = new URLSearchParams(raw);
        if (f.get('client_id') !== 'client-made-up' || f.get('client_secret') !== 'client-secret-made-up') return send(400, { code: 'invalid_client' });
        if (f.get('grant_type') === 'password') {
          return f.get('username') === 'casey' && f.get('password') === PASSWORD ? send(200, issue()) : send(400, { code: 'invalid_grant' });
        }
        if (f.get('grant_type') === 'refresh_token') {
          st.refreshes += 1;
          const presented = f.get('refresh_token');
          if (st.refuseRefresh || !st.refresh.has(presented)) return send(400, { code: 'invalid_grant' });
          st.refresh.delete(presented);
          if (st.refreshDelayMs) await new Promise((r) => setTimeout(r, st.refreshDelayMs));
          return send(200, issue());
        }
        return send(400, { code: 'unsupported_grant_type' });
      }
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      if (!bearer || !st.access.has(bearer)) return send(401, { code: 'invalid_token' });
      if (p === '/api/v1/users/me') return send(200, { username: 'casey' });
      if (p === '/api/v1/video-channels/caseys_streams') return send(200, { name: 'caseys_streams' });
      if (p === '/api/v1/users/me/videos') {
        if (st.onLives) await st.onLives();
        return u.searchParams.get('channelNameOneOf') === 'caseys_streams' ? send(200, { total: st.lives.length, data: st.lives }) : send(200, { total: 0, data: [] });
      }
      let m = /^\/api\/v1\/videos\/live\/([^/]+)\/sessions$/.exec(p);
      if (m) return send(200, { total: (st.sessions[m[1]] || []).length, data: st.sessions[m[1]] || [] });
      m = /^\/api\/v1\/videos\/([^/]+)\/embed-privacy$/.exec(p);
      if (m) {
        if (!st.videos[m[1]]) return send(404, {});
        if (req.method === 'PUT') { const b = JSON.parse(raw); st.embed[m[1]] = b; st.embedPuts.push(m[1]); return send(204); }
        if (st.embedHang.has(m[1])) return req.socket.destroy();
        if (st.embedDelayMs) await new Promise((r) => setTimeout(r, st.embedDelayMs));
        if (st.embedFail.has(m[1])) return send(500, {});
        const e = st.embed[m[1]] || { policy: 1, domains: [] };
        return send(200, { policy: { id: e.policy, label: 'x' }, domains: e.domains });
      }
      m = /^\/api\/v1\/videos\/([^/]+)\/chapters$/.exec(p);
      if (m && req.method === 'PUT') {
        if (!st.videos[m[1]]) return send(404, {});
        st.chapters[m[1]] = JSON.parse(raw);
        return send(204);
      }
      m = /^\/api\/v1\/videos\/([^/]+)$/.exec(p);
      if (m && st.videoDelayMs) await new Promise((r) => setTimeout(r, st.videoDelayMs));
      if (m) return st.videos[m[1]] ? send(200, st.videos[m[1]]) : send(404, { code: 'video_not_found' });
      return send(404, {});
    });
  });
  return { st, server };
}

test('peertube.js against a fake PeerTube and real Postgres', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const { st, server } = fakePeerTube();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const masterKey = crypto.randomBytes(32);
  const settings = { 'platform.peertube.url': origin, 'platform.peertube.channel': 'caseys_streams' };
  const alarms = [];
  const pt = createPeerTube({
    pool, masterKey, log: quiet, config: { get: (k) => settings[k] ?? null },
    notify: (key, title) => alarms.push({ key, title }),
  });
  const clean = async () => {
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id LIKE 'pt200-%'`);
    await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
  };
  const row = async () => (await pool.query(`SELECT * FROM stream.platform_credentials WHERE platform = 'peertube'`)).rows[0];
  const pieces = async () => (await pool.query(
    `SELECT p.stream_id, p.platform, p.recording_id, p.reported_start_at, p.reported_end_at, p.length_s, p.unsure, p.present
       FROM stream.recording_pieces p WHERE p.stream_id LIKE 'pt200-%' ORDER BY p.recording_id`)).rows;

  try {
    await serially(pool, async () => {
      await clean();

      await t.test('a wrong password is refused and nothing is stored', async () => {
        const r = await pt.connect({ username: 'casey', password: 'not-it', embedDomain: 'site.test' });
        assert.equal(r.ok, false);
        assert.equal(r.status, 400);
        assert.equal(await row(), undefined);
      });

      await t.test('connect stores the client and a refresh token, encrypted, and no password', async () => {
        const r = await pt.connect({ username: 'casey', password: PASSWORD, embedDomain: 'Site.Test' });
        assert.deepEqual(r, { ok: true, account: 'casey' });
        const x = await row();
        assert.equal(x.account, 'casey');
        assert.equal(x.embed_domain, 'site.test');
        assert.equal(decryptSecret('peertube.refresh_token', x.refresh_token, masterKey), 'refresh-1');
        assert.notEqual(x.refresh_token, 'refresh-1', 'the refresh token is stored encrypted');
        assert.ok(!JSON.stringify(x).includes(PASSWORD), 'the password is not in the row');
        assert.ok(!JSON.stringify(x).includes('client-secret-made-up'), 'the client secret is stored encrypted');
      });

      await t.test('an expired access token is refreshed and the rotated refresh token kept', async () => {
        await pool.query(`UPDATE stream.platform_credentials SET expires_at = now() - interval '1 minute' WHERE platform = 'peertube'`);
        const me = await pt.call('GET', '/api/v1/users/me');
        assert.equal(me.status, 200);
        assert.equal(st.refreshes, 1);
        const x = await row();
        assert.equal(decryptSecret('peertube.refresh_token', x.refresh_token, masterKey), 'refresh-2');
        assert.ok(new Date(x.expires_at).getTime() > Date.now() + 3 * HOUR);
        // A 401 on a token still in date refreshes too.
        st.access.clear();
        assert.equal((await pt.call('GET', '/api/v1/users/me')).status, 200);
        assert.equal(decryptSecret('peertube.refresh_token', (await row()).refresh_token, masterKey), 'refresh-3');
      });

      const base = Date.now() - 5 * 24 * HOUR + Math.floor(Math.random() * HOUR);
      const at = (h) => new Date(base + h * HOUR);
      await t.test('the sweep places a published overlapping replay and nothing else', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES
          ('pt200-a', $1, $2, 'pt200-yt-a'), ('pt200-b', $3, $4, NULL)`, [at(0), at(4), at(4.5), at(6)]);
        st.lives = [{ id: 7, uuid: 'live-uuid', isLive: true }];
        st.sessions['live-uuid'] = [
          // most of it in pt200-a (0–4 h), a little in pt200-b (4.5–6 h)
          { id: 1, startDate: at(0.1).toISOString(), endDate: at(4.6).toISOString(), replayVideo: { id: 11, uuid: 'rep-a' } },
          // a test push 30 days before any stream of this file
          { id: 2, startDate: at(-24 * 30).toISOString(), endDate: at(-24 * 30 + 0.5).toISOString(), replayVideo: { id: 12, uuid: 'rep-far' } },
          // still being written
          { id: 3, startDate: at(5).toISOString(), endDate: at(5.5).toISOString(), replayVideo: { id: 13, uuid: 'rep-wip' } },
          // published but private
          { id: 5, startDate: at(4.7).toISOString(), endDate: at(5.9).toISOString(), replayVideo: { id: 15, uuid: 'rep-priv' } },
          // a session that left no replay
          { id: 4, startDate: at(5.6).toISOString(), endDate: null, replayVideo: null },
        ];
        st.videos['rep-a'] = { uuid: 'rep-a', isLive: false, duration: 16_200, state: { id: 1 }, privacy: { id: 1 } };
        st.videos['rep-far'] = { uuid: 'rep-far', isLive: false, duration: 1_800, state: { id: 1 }, privacy: { id: 1 } };
        st.videos['rep-wip'] = { uuid: 'rep-wip', isLive: false, duration: 1_800, state: { id: 2 }, privacy: { id: 1 } };
        st.videos['rep-priv'] = { uuid: 'rep-priv', isLive: false, duration: 4_320, state: { id: 1 }, privacy: { id: 3 } };

        await pt.sweep();
        const got = await pieces();
        assert.deepEqual(got.map((p) => [p.stream_id, p.platform, p.recording_id, p.length_s, p.unsure, p.present]), [
          ['pt200-a', 'peertube', 'rep-a', 16_200, false, true],
        ], 'PeerTube\'s own recordings only: the YouTube id is the stream clock\'s');
        const pa = got.find((p) => p.recording_id === 'rep-a');
        assert.equal(pa.reported_start_at.getTime(), at(0.1).getTime(), 'PeerTube\'s session start is its reported start');
        assert.equal(pa.reported_end_at.getTime(), at(4.6).getTime(), 'and its end the reported end');
        assert.deepEqual(st.embed['rep-a'], { policy: 2, domains: ['site.test'] });
      });

      await t.test('a second sweep writes nothing new', async () => {
        const before = await pieces();
        const puts = st.embedPuts.length;
        await pt.sweep();
        assert.deepEqual(await pieces(), before);
        assert.equal(st.embedPuts.length, puts, 'an embed already restricted is not set again');
      });

      await t.test('a piece written again with a new reported start or length loses its measured first frame; one with the same keeps it', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('pt200-m', $1, $2)`, [at(10), at(12)]);
        st.sessions['live-uuid'].push(
          { id: 21, startDate: at(10).toISOString(), endDate: at(11).toISOString(), replayVideo: { id: 31, uuid: 'rep-same' } },
          { id: 22, startDate: at(11).toISOString(), endDate: at(12).toISOString(), replayVideo: { id: 32, uuid: 'rep-moved' } });
        st.videos['rep-same'] = { uuid: 'rep-same', isLive: false, duration: 3600, state: { id: 1 }, privacy: { id: 1 } };
        st.videos['rep-moved'] = { uuid: 'rep-moved', isLive: false, duration: 3600, state: { id: 1 }, privacy: { id: 1 } };
        // Both rows appear after the sweep read what it knows (a second writer between the read and
        // the write), each measured: rep-same with PeerTube's own times, rep-moved 30 s longer.
        st.onLives = async () => {
          st.onLives = null;
          await pool.query(
            `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present,
                                                  first_frame_at, first_frame_by, first_frame_margin_s, hearing_tries)
             VALUES ('pt200-m', 'peertube', 'rep-same', $1, 3600, true, $3, 'sound', 0.05, 2),
                    ('pt200-m', 'peertube', 'rep-moved', $2, 3630, true, $4, 'sound', 0.05, 2)`,
            [at(10), at(11), new Date(at(10).getTime() - 2000), new Date(at(11).getTime() - 2000)]);
        };
        await pt.sweep();
        assert.equal(st.onLives, null, 'vacuity: the rows were written mid-sweep');
        const r = Object.fromEntries((await pool.query(
          `SELECT recording_id, length_s, first_frame_at, first_frame_by, first_frame_margin_s, hearing_tries
             FROM stream.recording_pieces WHERE stream_id = 'pt200-m'`)).rows.map((x) => [x.recording_id, x]));
        assert.equal(r['rep-same'].first_frame_at.getTime(), at(10).getTime() - 2000, 'same times: the measurement stays');
        assert.equal(r['rep-same'].first_frame_by, 'sound');
        assert.equal(r['rep-same'].hearing_tries, 2);
        assert.equal(r['rep-moved'].length_s, 3600, 'PeerTube\'s length written');
        assert.deepEqual([r['rep-moved'].first_frame_at, r['rep-moved'].first_frame_by, r['rep-moved'].first_frame_margin_s, r['rep-moved'].hearing_tries],
          [null, null, null, 0], 'a new length: heard again');
      });

      await t.test('the sweep at stream end writes its journal line even when it placed nothing; with the module off, none', async () => {
        const lines = [];
        const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
        const pt5 = createPeerTube({ pool, masterKey, log, config: { get: (k) => settings[k] ?? null }, notify: () => {} });
        await pt5.streamEnded();
        assert.deepEqual(lines, [], 'not running: nothing swept, nothing written');
        pt5.start();
        try {
          await pt5.streamEnded();
          assert.ok(lines.includes('[peertube] sweep at stream end: 0 PeerTube recordings placed'), `lines: ${lines.join(' | ')}`);
        } finally { await pt5.stop(); }
      });

      await t.test('the status check reads reachable, signed in, the channel and the embeds', async () => {
        assert.deepEqual(await pt.status(), { reachable: true, signedIn: true, account: 'casey', channelFound: true, restrictEmbeds: true, embedsRestricted: true });
        st.embed['rep-a'] = { policy: 1, domains: [] };
        assert.equal((await pt.status()).embedsRestricted, false);
        await pt.sweep();
        assert.deepEqual(st.embed['rep-a'], { policy: 2, domains: ['site.test'] }, 'the recheck restricts it again');
      });

      await t.test('a replay made private is marked not present, and present again once public; unlisted stays present; a private one is placed once public', async () => {
        st.videos['rep-a'].privacy = { id: 3 };
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-a').present, false);
        st.videos['rep-a'].privacy = { id: 1 };
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-a').present, true);
        st.videos['rep-a'].privacy = { id: 2 }; // unlisted: watchable through the site
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-a').present, true, 'unlisted stays present');
        for (const id of [4, 5]) {
          st.videos['rep-a'].privacy = { id }; // internal, password-protected
          await pt.sweep();
          assert.equal((await pieces()).find((p) => p.recording_id === 'rep-a').present, false, `privacy ${id}`);
        }
        st.videos['rep-a'].privacy = { id: 1 };
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-priv'), undefined, 'vacuity: still private, still not placed');
        st.videos['rep-priv'].privacy = { id: 1 };
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-priv')?.stream_id, 'pt200-b');
      });

      await t.test('an unlisted replay is placed; with the embed switch off no embed-privacy request is made and the status does not judge embeds', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('pt200-u', $1, $2)`, [at(20), at(22)]);
        st.sessions['live-uuid'].push(
          { id: 41, startDate: at(20).toISOString(), endDate: at(21).toISOString(), replayVideo: { id: 51, uuid: 'rep-unl' } });
        st.videos['rep-unl'] = { uuid: 'rep-unl', isLive: false, duration: 3600, state: { id: 1 }, privacy: { id: 2 } };
        await pt.sweep();
        const placed = (await pieces()).find((p) => p.recording_id === 'rep-unl');
        assert.equal(placed?.stream_id, 'pt200-u');
        assert.equal(placed.present, true);
        assert.deepEqual(st.embed['rep-unl'], { policy: 2, domains: ['site.test'] }, 'switch on (the default): restricted as before');

        settings['platform.peertube.restrictEmbeds'] = false;
        try {
          st.sessions['live-uuid'].push(
            { id: 42, startDate: at(21).toISOString(), endDate: at(22).toISOString(), replayVideo: { id: 52, uuid: 'rep-unl2' } });
          st.videos['rep-unl2'] = { uuid: 'rep-unl2', isLive: false, duration: 3600, state: { id: 1 }, privacy: { id: 2 } };
          st.embed['rep-a'] = { policy: 1, domains: [] }; // switched on, the recheck would set this back
          const seen = st.log.length;
          await pt.sweep();
          assert.equal((await pieces()).find((p) => p.recording_id === 'rep-unl2')?.present, true, 'placed with the switch off');
          assert.ok(st.log.slice(seen).some((r) => r.path === '/api/v1/videos/rep-a'), 'vacuity: the recheck ran');
          const s = await pt.status();
          assert.deepEqual(s, { reachable: true, signedIn: true, account: 'casey', channelFound: true, restrictEmbeds: false, embedsRestricted: false });
          assert.deepEqual(st.log.slice(seen).filter((r) => r.path.includes('/embed-privacy')).map((r) => r.path), [],
            'no embed-privacy request in the sweep, the recheck or the status');
          assert.deepEqual(st.embed['rep-unl'], { policy: 2, domains: ['site.test'] }, 'what was already set is not undone');
        } finally { delete settings['platform.peertube.restrictEmbeds']; }

        await pt.sweep();
        assert.deepEqual(st.embed['rep-a'], { policy: 2, domains: ['site.test'] }, 'on again: the recheck restricts it');
        assert.deepEqual(st.embed['rep-unl2'], { policy: 2, domains: ['site.test'] });
      });

      await t.test('an older replay is rechecked too, the longest unchecked first', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('pt200-c', now() - interval '60 days', now() - interval '60 days' + interval '1 hour')`);
        await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present, checked_at)
           VALUES ('pt200-c', 'peertube', 'rep-old', now() - interval '60 days', 3600, true, '2000-01-01')`);
        await pt.sweep();
        const r = (await pool.query(`SELECT present, checked_at FROM stream.recording_pieces WHERE recording_id = 'rep-old'`)).rows[0];
        assert.equal(r.present, false, 'PeerTube no longer has it');
        assert.ok(r.checked_at.getTime() > Date.now() - 60_000, 'checked now');
      });

      await t.test('a replay PeerTube no longer has is marked not present', async () => {
        delete st.videos['rep-a'];
        await pt.sweep();
        assert.equal((await pieces()).find((p) => p.recording_id === 'rep-a').present, false);
      });

      await t.test('a refused refresh signs out with one alarm, and calls stop', async () => {
        st.refuseRefresh = true;
        st.access.clear();
        await assert.rejects(pt.call('GET', '/api/v1/users/me'), SignedOut);
        await assert.rejects(pt.call('GET', '/api/v1/users/me'), SignedOut);
        await pt.sweep();
        assert.deepEqual(alarms, [{ key: 'peertube.signedout', title: 'PeerTube signed out' }]);
        const x = await row();
        assert.equal(x.refresh_token, null);
        assert.equal(x.access_token, null);
        const s = await pt.status();
        assert.equal(s.signedIn, false);
        assert.equal(s.reachable, true);
        // Connecting again brings it back.
        st.refuseRefresh = false;
        assert.equal((await pt.connect({ username: 'casey', password: PASSWORD, embedDomain: 'site.test' })).ok, true);
        assert.equal((await pt.status()).signedIn, true);
      });

      await t.test('another PeerTube address in the setting: no token, refresh token or client secret is sent to it', async () => {
        const other = fakePeerTube();
        await new Promise((r) => other.server.listen(0, '127.0.0.1', r));
        try {
          settings['platform.peertube.url'] = `http://127.0.0.1:${other.server.address().port}`;
          const s = await pt.status();
          assert.equal(s.signedIn, false, 'the sign-in belongs to the other PeerTube');
          assert.equal(s.reachable, true);
          await pool.query(`UPDATE stream.platform_credentials SET expires_at = now() - interval '1 minute' WHERE platform = 'peertube'`);
          await pt.sweep();
          await assert.rejects(pt.call('GET', '/api/v1/users/me'), SignedOut);
          assert.ok(other.st.log.length > 0, 'vacuity: the other PeerTube was asked something');
          for (const r of other.st.log) {
            assert.equal(r.auth, null, `${r.path} carried a bearer token`);
            assert.doesNotMatch(r.body, /refresh_token|client_secret/, `${r.path} carried the stored sign-in`);
          }
          assert.equal(other.st.refreshes, 0);
        } finally {
          settings['platform.peertube.url'] = origin;
          await new Promise((r) => other.server.close(r));
        }
        assert.equal((await pt.status()).signedIn, true, 'the first PeerTube again: signed in as before');
      });

      await t.test('the embeds check reads only the last 30 days, and a recording PeerTube does not answer for is unknown', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('pt200-old', now() - interval '90 days', now() - interval '89 days')`);
        await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s)
           SELECT 'pt200-old', 'peertube', 'pt200-old-' || n, now() - interval '90 days' + n * interval '1 second', 60
             FROM generate_series(1, 400) AS n`);
        st.embedDelayMs = 50;
        try {
          st.videos['rep-a'] = { uuid: 'rep-a', isLive: false, duration: 16_200, state: { id: 1 }, privacy: { id: 1 } };
          await pool.query(`UPDATE stream.recording_pieces SET present = true WHERE recording_id = 'rep-a'`);
          const t0 = Date.now();
          const s = await pt.status();
          assert.ok(Date.now() - t0 < 3000, `status took ${Date.now() - t0} ms with 400 old recordings`);
          assert.equal(s.embedsRestricted, true);
          st.embedFail.add('rep-a');
          assert.equal((await pt.status()).embedsRestricted, null, 'a non-200 is unknown, not "not restricted"');
          st.embedFail.clear();
          st.embedHang.add('rep-a');
          const hung = await pt.status();
          assert.equal(hung.signedIn, true);
          assert.equal(hung.embedsRestricted, null, 'no answer at all is unknown too');
        } finally {
          st.embedDelayMs = 0;
          st.embedFail.clear();
          st.embedHang.clear();
        }
      });

      await t.test('a connect that lands during a refresh keeps its own tokens', async () => {
        await pool.query(`UPDATE stream.platform_credentials SET expires_at = now() - interval '1 minute' WHERE platform = 'peertube'`);
        st.refreshDelayMs = 300;
        try {
          const before = st.refreshes;
          const inFlight = pt.call('GET', '/api/v1/users/me');
          while (st.refreshes === before) await new Promise((r) => setTimeout(r, 5));
          assert.equal((await pt.connect({ username: 'casey', password: PASSWORD, embedDomain: 'site.test' })).ok, true);
          const fromConnect = decryptSecret('peertube.refresh_token', (await row()).refresh_token, masterKey);
          assert.equal((await inFlight).status, 200);
          assert.equal(decryptSecret('peertube.refresh_token', (await row()).refresh_token, masterKey), fromConnect);
        } finally { st.refreshDelayMs = 0; }
      });

      await t.test('stop() waits for a refresh in flight, so the rotated token survives the pool ending', async () => {
        const pool2 = new Pool({ connectionString: URL_, max: 2 });
        const pt2 = createPeerTube({ pool: pool2, masterKey, log: quiet, config: { get: (k) => settings[k] ?? null }, notify: (key, title) => alarms.push({ key, title }) });
        await pool.query(`UPDATE stream.platform_credentials SET expires_at = now() - interval '1 minute' WHERE platform = 'peertube'`);
        const alarmsBefore = alarms.length;
        st.refreshDelayMs = 300;
        let inFlight;
        try {
          const before = st.refreshes;
          inFlight = pt2.call('GET', '/api/v1/users/me').catch((e) => e);
          while (st.refreshes === before) await new Promise((r) => setTimeout(r, 5));
          await pt2.stop();
          await pool2.end();
        } finally { st.refreshDelayMs = 0; }
        await inFlight;
        // A new process: it refreshes with the token the first one stored.
        await pool.query(`UPDATE stream.platform_credentials SET expires_at = now() - interval '1 minute' WHERE platform = 'peertube'`);
        const pt3 = createPeerTube({ pool, masterKey, log: quiet, config: { get: (k) => settings[k] ?? null }, notify: (key, title) => alarms.push({ key, title }) });
        assert.equal((await pt3.call('GET', '/api/v1/users/me')).status, 200);
        assert.equal(alarms.length, alarmsBefore, 'no sign-out alarm');
      });

      await t.test('stop() ends a sweep at its next request: a slow PeerTube never holds a shutdown for the whole sweep', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('pt200-slow', now() - interval '3 days', now() - interval '3 days' + interval '1 hour')`);
        await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s)
           SELECT 'pt200-slow', 'peertube', 'pt200-slow-' || n, now() - interval '3 days' + n * interval '1 minute', 60
             FROM generate_series(1, 20) AS n`);
        const pt4 = createPeerTube({ pool, masterKey, log: quiet, config: { get: (k) => settings[k] ?? null }, notify: (key, title) => alarms.push({ key, title }) });
        st.videoDelayMs = 400;
        try {
          const seen = st.log.length;
          const sweeping = pt4.sweep().catch((e) => e);
          while (!st.log.slice(seen).some((r) => /^\/api\/v1\/videos\/pt200-slow-/.test(r.path))) await new Promise((r) => setTimeout(r, 5));
          const t0 = Date.now();
          await pt4.stop();
          assert.ok(Date.now() - t0 < 2000, `stop took ${Date.now() - t0} ms; the whole recheck is 20 × 400 ms`);
          await sweeping;
        } finally { st.videoDelayMs = 0; }
      });

      await t.test('the routes take the secret only: 127.0.0.1 without it is refused', async () => {
        const express = require('express');
        const { createAuth } = require('./auth');
        const { requireSecret } = createAuth({ env: { STREAM_API_SECRET: 'made-up-secret-for-this-test', STREAM_API_ENFORCE: '1' }, warn() {} });
        const app = express();
        app.use(express.json());
        pt.registerRoutes(app, { requireSecret, wrap: (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next) });
        const srv = app.listen(0, '127.0.0.1');
        await new Promise((r) => srv.once('listening', r));
        try {
          const b = `http://127.0.0.1:${srv.address().port}`;
          for (const [method, p] of [['GET', '/peertube/status'], ['POST', '/peertube/connect'], ['POST', '/peertube/disconnect'], ['POST', '/peertube/chapters']]) {
            const r = await fetch(`${b}${p}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
            assert.equal(r.status, 401, `${method} ${p} without the secret`);
          }
          const ok = await fetch(`${b}/peertube/status`, { headers: { authorization: 'Bearer made-up-secret-for-this-test' } });
          assert.equal(ok.status, 200);
          assert.equal((await ok.json()).signedIn, true);

          // Chapters: written to a present recording of the site's as given; anything else is refused unsent.
          const put = (body) => fetch(`${b}/peertube/chapters`, {
            method: 'POST', headers: { authorization: 'Bearer made-up-secret-for-this-test', 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
          const chapters = [{ timecode: 0, title: 'Opening' }, { timecode: 750, title: 'The first subject' }];
          assert.equal((await put({ uuid: 'rep-a', chapters })).status, 200);
          assert.deepEqual(st.chapters['rep-a'], { chapters });
          assert.equal((await put({ uuid: 'rep-far', chapters })).status, 404, 'not a piece of the site');
          assert.equal((await put({ uuid: 'rep-a', chapters: [{ timecode: -1, title: 'x' }] })).status, 400);
          assert.equal((await put({ uuid: 'rep-a', chapters: [{ timecode: 5, title: '  ' }] })).status, 400);
          assert.deepEqual(Object.keys(st.chapters), ['rep-a']);
        } finally { await new Promise((r) => srv.close(r)); }
      });

      await t.test('disconnect forgets the sign-in and keeps the pieces', async () => {
        const n = (await pieces()).length;
        await pt.disconnect();
        assert.equal(await row(), undefined);
        assert.equal((await pieces()).length, n);
        await assert.rejects(pt.call('GET', '/api/v1/users/me'), SignedOut);
      });
    });
  } finally {
    await clean().catch(() => {});
    await pt.stop();
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
