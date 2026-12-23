// The after-stream text (after-stream-text.js) through POST /recordings/subtitles
// (recording-subtitles.js), a REAL Postgres, a stand-in model (`ai`: it leaves out uh and um, fixes
// capitals and the last full stop, and adds a word to one passage, which the check refuses), a
// stand-in PeerTube client and a recorded stand-in for web's YouTube route:
//   • an English post is answered at once (after: 'running'); the reading text is kept beside what
//     was heard (a line with no word left is '', a refused passage keeps what was heard), `text` and
//     `word_starts` untouched; English goes to PeerTube and to YouTube once, in the reading text;
//     each translation is stored and goes to PeerTube only; the spend is counted; a later sweep
//     writes nothing again; no cue text in the journal;
//   • at the cap the pass stops where it is: the state is done, English is written, the earlier
//     translations are gone and none is made;
//   • a pass left in the middle (its process gone) is resumed by the next sweep (retime()), and the
//     sweep writes none of that stream's tracks while it is in progress;
//   • an old transcript (never passed) is written by the sweep as before, a translation in its
//     language to YouTube too, as heard.
// Fixtures: random stream ids in the 9xxxxxxxx range, deleted before and after. A THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test after-stream-text.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createRecordingSubtitles } = require('./recording-subtitles');
const { CAPTION_LANGUAGES } = require('./captionLanguages.generated.js');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const CODE_OF = Object.fromEntries(CAPTION_LANGUAGES.MENU.map((l) => [l.english, l.code]));

/** A stand-in model. Reading: uh and um left out, the first letter a capital, a full stop at the
 *  end; a passage holding "refuseme" gets a word added (refused). Translation: "<lang>:" before each. */
// `leaveOut`: a translation answer for more than one sentence leaves out the one ending so (as a
// real model did in about one call in five, measured 2026-12-15).
function standInAi({ hang = false, fail = false, leaveOut = null } = {}) {
  const calls = [];
  const asked = [];
  return {
    calls,
    asked,
    route: (slot) => ({ enabled: true, slot }),
    chat: async (route, req) => {
      calls.push(route.slot);
      const into = /Translate into (.+)\./.exec(req.system);
      if (into) asked.push(into[1]);
      if (hang) return new Promise(() => {});
      if (fail) throw Object.assign(new Error('stand-in outage'), { code: 'http_503' });
      const items = JSON.parse(req.messages[0].content);
      let answer;
      if (route.slot === 'captions.reading') {
        answer = items.map(({ i, text }) => {
          if (text.includes('refuseme')) return { i, text: `${text} indeed` };
          let t = text.split(' ').filter((w) => !/^(uh|um)$/.test(w)).join(' ');
          t = t.charAt(0).toUpperCase() + t.slice(1);
          return { i, text: /[.?!]$/.test(t) ? t : `${t}.` };
        });
      } else {
        const lang = CODE_OF[/Translate into (.+)\./.exec(req.system)[1]];
        answer = items.filter(({ text }) => !(leaveOut && items.length > 1 && text.endsWith(leaveOut)))
          .map(({ i, text }) => ({ i, text: `${lang}:${text}` }));
      }
      return { text: `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``, usage: { in: 1000, out: 500 }, stopReason: 'end_turn' };
    },
  };
}

test('the after-stream text: reading text, translations, the cap, a resumed pass', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const values = { 'captions.readingPriceInPerM': 1, 'captions.readingPriceOutPerM': 2, 'captions.translatePriceInPerM': 1, 'captions.translatePriceOutPerM': 2, 'captions.afterCapUsd': 2 };
  const config = { get: (k) => values[k] ?? null };
  const puts = [];
  const web = [];
  const journal = [];
  const log = { log: (l) => journal.push(l), warn: (l) => journal.push(l) };
  const peertube = {
    running: () => true,
    call: async (method, path, form) => { puts.push({ path, vtt: await form.get('captionfile').text() }); return { status: 204 }; },
  };
  const postToWeb = async (b) => { web.push(b); return { status: 200, body: { outcome: 'written', words: 'Written.', units: 450 } }; };
  const alarms = [];
  const make = (ai) => createRecordingSubtitles({ pool, peertube, postToWeb, log, ai, config, notify: (...a) => alarms.push(a) });
  let subs = make(standInAi({ leaveOut: 'Like the end.' }));
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  // The route is registered on a router whose instance the tests swap (a "new process").
  app.use((req, res, next) => current(req, res, next));
  let current;
  const mount = () => { const r = express.Router(); subs.registerRoutes(r, { wrap, requireCaptionsToken: (_q, _s, n) => n() }); current = r; };
  mount();
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/recordings/subtitles`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const streamId = 900_000_000 + crypto.randomInt(99_999_997);
  const oldId = streamId + 1;
  /** A past stream whose English was passed and translated into German before the settings changed. */
  const madeId = streamId + 2;
  const T0 = Math.floor(Date.now() / 1000) - 3 * 86_400;
  const at = (s) => new Date((T0 + s) * 1000);
  const clean = () => pool.query('DELETE FROM stream.sessions WHERE stream_id = ANY($1)', [[String(streamId), String(oldId), String(madeId)]]);
  const cues = [
    { a: T0 + 100, b: T0 + 102, speaker: null, text: 'um so we are back', w: [0, 300, 600, 900, 1200] },
    { a: T0 + 102.5, b: T0 + 104, speaker: null, text: 'uh uh', w: [0, 500] },
    { a: T0 + 103, b: T0 + 105, speaker: 'guest', text: 'refuseme please' },
    { a: T0 + 104.2, b: T0 + 106, speaker: null, text: 'is everyone here', w: [0, 400, 800] },
    { a: T0 + 200, b: T0 + 202, speaker: null, text: 'like the end. um' },
  ];
  const linesOf = async (id, lang = 'en') => (await pool.query(
    `SELECT text, word_starts, reading_text, reading_starts FROM stream.transcript_lines WHERE stream_id = $1 AND language = $2 ORDER BY starts_at, id`,
    [String(id), lang])).rows;
  const stateOf = async (id) => (await pool.query(
    `SELECT after_state, after_spent_usd::float8 AS spent FROM stream.transcripts WHERE stream_id = $1 AND language = 'en'`, [String(id)])).rows[0];
  const langsOf = async (id) => (await pool.query('SELECT language FROM stream.transcripts WHERE stream_id = $1 ORDER BY language', [String(id)])).rows.map((r) => r.language);

  try {
    await serially(pool, async () => {
      await clean();
      for (const id of [streamId, oldId, madeId]) {
        await pool.query('INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)', [String(id), at(0), at(3600)]);
        // YouTube reports its start 5.8 s after its first frame (config/stream-clock.mjs).
        await pool.query(
          `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present) VALUES
             ($1, 'peertube', $2, $3, 3600, true), ($1, 'youtube', $4, $5, 3600, true)`,
          [String(id), `pt-${id}`, at(0), `yt-${id}`, new Date((T0 + 5.8) * 1000)]);
      }
      const ptLangs = (id) => puts.filter((p) => p.path.includes(`/pt-${id}/`)).map((p) => p.path.split('/').pop());
      const ytOf = (id) => web.filter((w) => w.videoId === `yt-${id}`);

      await t.test('an English post: read, written once in English, translated to PeerTube only', async () => {
        const r = await post({ stream_id: streamId, language: 'en', cues });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, { ok: true, stream_id: streamId, language: 'en', kept: 5, pieces: [], after: 'running' });
        const job = await subs.after.run(streamId);
        assert.equal(job.cancelled, false);
        assert.deepEqual((await linesOf(streamId)).map((l) => [l.reading_text, l.reading_starts]), [
          ['So we are back', [300, 600, 900, 1200]],
          ['', null],
          ['refuseme please', null], // refused twice: what was heard
          ['is everyone here.', [0, 400, 800]],
          ['Like the end.', null],
        ]);
        assert.deepEqual((await linesOf(streamId)).map((l) => [l.text, l.word_starts]), cues.map((c) => [c.text, c.w ?? null]));
        // English: PeerTube and YouTube once each, in the reading text, the empty line left out.
        assert.equal(ytOf(streamId).length, 1);
        const vtt = ytOf(streamId)[0].vtt;
        assert.match(vtt, /So we are back/);
        assert.doesNotMatch(vtt, /\buh\b|\bum\b/);
        assert.equal((vtt.match(/-->/g) || []).length, 4);
        // Translations: stored, to PeerTube only.
        assert.deepEqual(await langsOf(streamId), ['de', 'en', 'es', 'fr', 'pt']);
        assert.deepEqual(ptLangs(streamId).sort(), ['de', 'en', 'es', 'fr', 'pt']);
        const es = (await pool.query(
          `SELECT extract(epoch FROM starts_at)::float8 AS a, extract(epoch FROM ends_at)::float8 AS b, speaker, text FROM stream.transcript_lines
            WHERE stream_id = $1 AND language = 'es' ORDER BY starts_at, id`, [String(streamId)])).rows;
        assert.deepEqual(es.map((l) => [l.speaker, l.text]), [
          [null, 'es:So we are back is everyone here.'], ['guest', 'es:refuseme please'], [null, 'es:Like the end.']]);
        // The sentence from its own first kept word ("so", +0.3 s) to the last line's end.
        assert.ok(Math.abs(es[0].a - (T0 + 100.3)) < 0.01 && Math.abs(es[0].b - (T0 + 106)) < 0.01, JSON.stringify(es[0]));
        // Two reading calls (the group, the refused passage alone) and four translations, each answer
        // short one sentence and that sentence asked again alone: ten calls, $0.002 each.
        const st = await stateOf(streamId);
        assert.equal(st.after_state, 'done');
        assert.ok(Math.abs(st.spent - 0.020) < 1e-9, String(st.spent));
        // A sweep after: nothing written again for this stream (no translation to YouTube either).
        await subs.retime();
        assert.equal(ptLangs(streamId).length + ytOf(streamId).length, 6);
        for (const c of cues) for (const line of journal) assert.ok(!line.includes(c.text), line);
      });

      await t.test('at the cap the pass stops where it is: English written, no translation', async () => {
        values['captions.afterCapUsd'] = 0.001;
        const yt = ytOf(streamId).length;
        const r = await post({ stream_id: streamId, language: 'en', cues });
        assert.equal(r.body.after, 'running');
        await subs.after.run(streamId);
        const lines = await linesOf(streamId);
        assert.equal(lines[0].reading_text, 'So we are back');
        assert.equal(lines[2].reading_text, null, 'the refused passage was not sent again past the cap');
        assert.equal((await stateOf(streamId)).after_state, 'done');
        assert.deepEqual(await langsOf(streamId), ['en'], 'the earlier translations went with the new post');
        assert.equal(ytOf(streamId).length, yt + 1);
        assert.ok(journal.some((l) => /reached the after-stream cap/.test(l)));
        assert.equal(alarms.length, 1, 'one alarm at the cap, not one per call past it');
        assert.equal(alarms[0][0], 'captions.after.cap');
        for (const c of cues) assert.ok(!alarms[0].join(' ').includes(c.text), 'no word in the alarm');
        // The same stream's pass started again over the cap (a restart in the middle): no second alarm.
        await pool.query(`UPDATE stream.transcripts SET after_state = 'reading' WHERE stream_id = $1 AND language = 'en'`, [String(streamId)]);
        await subs.after.run(streamId);
        assert.equal(alarms.length, 1, 'a resumed pass at the cap does not alarm again');
        assert.equal((await stateOf(streamId)).after_state, 'done');
        alarms.length = 0;
        values['captions.afterCapUsd'] = 2;
      });

      await t.test('a pass left in the middle is resumed by the next sweep', async () => {
        subs = make(standInAi({ hang: true })); // a process that stops answering
        mount();
        const yt = ytOf(streamId).length;
        const pt = ptLangs(streamId).length;
        assert.equal((await post({ stream_id: streamId, language: 'en', cues })).body.after, 'running');
        await new Promise((r) => setTimeout(r, 50));
        assert.equal((await stateOf(streamId)).after_state, 'reading');
        // The next process: its sweep picks the pass up and writes none of the stream's tracks itself.
        const ai = standInAi();
        subs = make(ai);
        mount();
        await subs.retime();
        const job = await subs.after.run(streamId);
        assert.ok(ai.calls.includes('captions.reading'));
        assert.equal(job.passagesDone, job.passages);
        assert.equal((await stateOf(streamId)).after_state, 'done');
        assert.equal((await linesOf(streamId))[1].reading_text, '');
        assert.deepEqual(await langsOf(streamId), ['de', 'en', 'es', 'fr', 'pt']);
        assert.equal(ytOf(streamId).length, yt + 1, 'YouTube once');
        assert.equal(ptLangs(streamId).length, pt + 5);
      });

      await t.test('a repeat English post clears the tracks, so a pass stopped before writing them is caught up by the sweep', async () => {
        const rows = async () => Number((await pool.query(
          `SELECT count(*) FROM stream.subtitle_tracks k JOIN stream.recording_pieces p ON p.id = k.piece_id WHERE p.stream_id = $1`, [String(streamId)])).rows[0].count);
        assert.equal(await rows(), 6, 'English on both pieces, the four translations on PeerTube');
        // A track in a language the post does not replace keeps its row (the sweep would upload it again).
        await pool.query(
          `INSERT INTO stream.subtitle_tracks (piece_id, language, first_frame_at, length_s, failed_tries)
           SELECT id, 'sv', now(), 60, 0 FROM stream.recording_pieces WHERE stream_id = $1 ORDER BY id LIMIT 1`, [String(streamId)]);
        subs = make(standInAi({ hang: true }));
        mount();
        const yt = ytOf(streamId).length;
        const pt = ptLangs(streamId).length;
        assert.equal((await post({ stream_id: streamId, language: 'en', cues })).body.after, 'running');
        assert.equal(await rows(), 1, 'every track the post replaces is to be written anew; the sv one stays');
        // The process moved the state on and stopped before writing anything.
        await pool.query(`UPDATE stream.transcripts SET after_state = 'done' WHERE stream_id = $1 AND language = 'en'`, [String(streamId)]);
        subs = make(standInAi());
        mount();
        await subs.retime();
        assert.equal(ytOf(streamId).length, yt + 1);
        assert.equal(ptLangs(streamId).length, pt + 1);
        assert.equal(await rows(), 3);
      });

      await t.test('failed calls are not sent again passage by passage: three in a row stop each phase', async () => {
        // Thirty passages of about 150 words: four reading groups, several translation groups.
        const many = [];
        for (let p = 0; p < 30; p++) {
          for (let l = 0; l < 10; l++) {
            const a = T0 + 300 + p * 60 + l * 3;
            many.push({ a, b: a + 2.5, speaker: null, text: 'um we talk about the made-up plan for the bridge and the road again today' });
          }
        }
        const ai = standInAi({ fail: true });
        subs = make(ai);
        mount();
        const yt = ytOf(streamId).length;
        const warned = journal.length;
        assert.equal((await post({ stream_id: streamId, language: 'en', cues: many })).body.after, 'running');
        await subs.after.run(streamId);
        const reading = ai.calls.filter((s) => s === 'captions.reading').length;
        const translating = ai.calls.filter((s) => s === 'captions.translate').length;
        // Three failures stop the phase; with two calls in flight one more may already be on its way.
        assert.ok(reading >= 3 && reading <= 4, `reading calls: ${reading}`);
        assert.ok(translating >= 3 && translating <= 4, `translation calls: ${translating}`);
        assert.equal((await stateOf(streamId)).after_state, 'done');
        assert.ok((await linesOf(streamId)).every((l) => l.reading_text === null), 'every line kept as heard');
        assert.deepEqual(await langsOf(streamId), ['en']);
        assert.equal(ytOf(streamId).length, yt + 1, 'English delivered as it stands');
        assert.match(ytOf(streamId).at(-1).vtt, /um we talk about/);
        const lines = journal.slice(warned).filter((l) => /failed in a row/.test(l));
        assert.equal(lines.length, 2, lines.join('\n'));
      });

      await t.test('spoken Spanish, translated into English and Italian: no reading pass, translated as heard', async () => {
        values['captions.spokenLanguage'] = 'es';
        values['captions.translateLanguages'] = ['en', 'it', 'es'];
        // No reading price: a language other than English never needs one.
        delete values['captions.readingPriceInPerM'];
        delete values['captions.readingPriceOutPerM'];
        try {
          // The English above was posted as heard, not made from Spanish: posting Spanish keeps it, and
          // the pass would not translate over it. This stream starts without it.
          await pool.query(`DELETE FROM stream.transcripts WHERE stream_id = $1 AND language = 'en'`, [String(streamId)]);
          const ai = standInAi();
          subs = make(ai);
          mount();
          const yt = ytOf(streamId).length;
          const pt = ptLangs(streamId).length;
          const heard = [
            { a: T0 + 100, b: T0 + 102, speaker: null, text: 'eh bueno ya estamos', w: [0, 300, 600, 900] },
            { a: T0 + 102.5, b: T0 + 104, speaker: null, text: 'hola a todos.' },
          ];
          const r = await post({ stream_id: streamId, language: 'es', cues: heard });
          assert.equal(r.body.after, 'running');
          await subs.after.run(streamId);
          assert.ok(!ai.calls.includes('captions.reading'), 'no reading pass');
          assert.deepEqual(ai.asked.sort(), ['English', 'Italian'], 'never into the spoken language');
          const state = (await pool.query(
            `SELECT after_state FROM stream.transcripts WHERE stream_id = $1 AND language = 'es'`, [String(streamId)])).rows[0];
          assert.equal(state.after_state, 'done');
          assert.ok((await linesOf(streamId, 'es')).every((l) => l.reading_text === null), 'kept as heard');
          assert.deepEqual(await langsOf(streamId), ['en', 'es', 'it'], 'the English transcript went with the new post; its translations replace it');
          const en = (await pool.query(
            `SELECT text FROM stream.transcript_lines WHERE stream_id = $1 AND language = 'en' ORDER BY starts_at, id`, [String(streamId)])).rows;
          assert.deepEqual(en.map((l) => l.text), ['en:eh bueno ya estamos hola a todos.'], 'translated from what was heard');
          // Spanish to YouTube once (as heard) and PeerTube; the translations to PeerTube only.
          assert.equal(ytOf(streamId).length, yt + 1);
          assert.equal(ytOf(streamId).at(-1).language, 'es');
          assert.match(ytOf(streamId).at(-1).vtt, /eh bueno ya estamos/);
          assert.deepEqual(ptLangs(streamId).slice(pt).sort(), ['en', 'es', 'it']);
        } finally {
          values['captions.spokenLanguage'] = null;
          values['captions.translateLanguages'] = null;
          values['captions.readingPriceInPerM'] = 1;
          values['captions.readingPriceOutPerM'] = 2;
        }
      });

      await t.test('a translation is known as one whatever the settings say now: never to YouTube, replaced with its source', async () => {
        // A past stream: English passed (done), its German translation made from it; no track written yet.
        await pool.query(
          `INSERT INTO stream.transcripts (stream_id, language, after_state, made_from) VALUES ($1, 'en', 'done', NULL), ($1, 'de', NULL, 'en')`, [String(madeId)]);
        await pool.query(
          `INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
             ($1, 'en', $2, $3, NULL, 'a made-up line'), ($1, 'de', $2, $3, NULL, 'eine erfundene Zeile')`, [String(madeId), at(60), at(62)]);
        const tracks = async () => (await pool.query(
          `SELECT k.language FROM stream.subtitle_tracks k JOIN stream.recording_pieces p ON p.id = k.piece_id
            WHERE p.stream_id = $1 ORDER BY k.language`, [String(madeId)])).rows.map((r) => r.language);
        const forget = () => pool.query(
          'DELETE FROM stream.subtitle_tracks WHERE piece_id IN (SELECT id FROM stream.recording_pieces WHERE stream_id = $1)', [String(madeId)]);
        try {
          // (a) German switched off the translation list since: the sweep still keeps it off YouTube.
          values['captions.translateLanguages'] = ['es', 'pt', 'fr'];
          await subs.retime();
          assert.deepEqual(ytOf(madeId).map((w) => w.language), ['en'], 'no machine translation on YouTube');
          assert.deepEqual(ptLangs(madeId).sort(), ['de', 'en']);
          // (b) The spoken language changed since: still none to YouTube.
          values['captions.spokenLanguage'] = 'es';
          values['captions.translateLanguages'] = null;
          await forget();
          await subs.retime();
          assert.ok(!ytOf(madeId).some((w) => w.language === 'de'), 'no machine translation on YouTube');
          // (c) English posted again, German no longer on the list: its translation and track go with it.
          values['captions.spokenLanguage'] = null;
          values['captions.translateLanguages'] = ['es', 'pt', 'fr'];
          await subs.retime();
          assert.ok((await tracks()).includes('de'), 'premise: the German track is recorded');
          const r = await post({ stream_id: madeId, language: 'en', cues: [{ a: T0 + 60, b: T0 + 62, speaker: null, text: 'a made-up line again' }] });
          assert.equal(r.status, 200);
          await subs.after.run(madeId);
          assert.ok(!(await langsOf(madeId)).includes('de'), 'the stale German translation is gone');
          assert.ok(!(await tracks()).includes('de'), 'and its track row');
        } finally {
          values['captions.spokenLanguage'] = null;
          values['captions.translateLanguages'] = null;
        }
      });

      await t.test('an old transcript is written by the sweep as before, as heard', async () => {
        await pool.query(`INSERT INTO stream.transcripts (stream_id, language) VALUES ($1, 'en'), ($1, 'es')`, [String(oldId)]);
        await pool.query(
          `INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
             ($1, 'en', $2, $3, NULL, 'uh old words'), ($1, 'es', $2, $3, NULL, 'palabras viejas')`, [String(oldId), at(50), at(52)]);
        await subs.retime();
        assert.deepEqual(ytOf(oldId).map((w) => w.language).sort(), ['en', 'es']);
        assert.match(ytOf(oldId).find((w) => w.language === 'en').vtt, /uh old words/);
        assert.deepEqual(ptLangs(oldId).sort(), ['en', 'es']);
        assert.equal((await stateOf(oldId)).after_state, null);
      });
      await clean();
    });
  } finally {
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
