// Past streams against a real Postgres (v200's recording_pieces and stream_chapters):
//   • the chapters route stores the block on the stream whose YouTube recording it is, a second call
//     replaces them, and each present PeerTube recording is asked once, with times from its own
//     first frame (the one before it dropped, one at 0 carrying the chapter in progress); the answer
//     stays YouTube's;
//   • a stream's page reads its pieces and chapters on the stream's clock; PeerTube's pieces only
//     while PeerTube is on;
//   • the list holds the site's ended streams with a recording to play, newest first, titled from
//     what the site knows, then the mirror's rows it does not already hold.
//
// Each case is one transaction, rolled back. Stream ids start 'ps-'. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/pastStreams.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { canOpenPastStream, listPastStreams, loadPastStream, searchTranscript, transcriptWindow } from "./pastStreams.ts";
import { storeStreamChapters, type PieceChapter } from "./streamChapters.ts";
import { chaptersPostResponse } from "./recordingChaptersRoute.ts";
import type { Vod } from "./vods.ts";
import { vodPlatforms, vodStill } from "./vodRow.ts";
import { STREAM_CLOCK } from "./streamClock.generated.mjs";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

const START = "2026-11-02T20:00:00Z";
const ms = (iso: string) => Date.parse(iso);
const plus = (s: number) => new Date(ms(START) + s * 1000).toISOString();
const BLOCK = "0:00 Opening\n0:20:00 The first subject\n0:45:00 Questions";
const YT = { platform: "youtube", recordingId: "psvideo0001" } as const;

async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  // A one-hour stream recorded by YouTube whole, and by PeerTube in two pieces with a drop between.
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES ('ps-a', $1, $2, 'psvideo0001')`, [START, plus(3600)]);
  // YouTube reports its start 5.8 s after its first frame, PeerTube 1.25 s (config/stream-clock.mjs):
  // YouTube's first frame = START, PeerTube's 5 s and 1,800 s in.
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES
    ('ps-a', 'youtube', 'psvideo0001', $1, NULL),
    ('ps-a', 'peertube', 'ps-uuid-1', $2, 1500),
    ('ps-a', 'peertube', 'ps-uuid-2', $3, 1800)`, [plus(5.8), plus(6.25), plus(1801.25)]);
  return { q };
}

function fakeStreamApi() {
  const asked: { uuid: string; chapters: PieceChapter[] }[] = [];
  return { asked, push: async (uuid: string, chapters: PieceChapter[]) => { asked.push({ uuid, chapters }); return true; } };
}

test("the chapters route stores the block on the stream and writes each PeerTube recording once, timed from its first frame", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const api = fakeStreamApi();
  const lines: string[] = [];
  const req = new Request("http://site.test/api/internal/recording/chapters", {
    method: "POST", body: JSON.stringify({ videoId: "psvideo0001", block: BLOCK }),
    headers: { authorization: "Bearer test-internal-secret", "content-type": "application/json" },
  });
  const res = await chaptersPostResponse(req, {
    secret: "test-internal-secret", context: async () => null,
    log: { info: (s: string) => { lines.push(s); }, error: (s: string) => { lines.push(s); } },
    store: async (videoId, block) => JSON.stringify(await storeStreamChapters(q, { platform: "youtube", recordingId: videoId }, block, api.push)),
  });
  // The answer is YouTube's as before (no streamer set up in this test: failed), whatever the site did.
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { outcome: string }).outcome, "failed");

  const rows = (await q(`SELECT at, title FROM stream.stream_chapters WHERE stream_id = 'ps-a' ORDER BY at`)).rows;
  assert.deepEqual(rows.map((r) => [new Date(r.at).toISOString(), r.title]), [
    [plus(0), "Opening"], [plus(1200), "The first subject"], [plus(2700), "Questions"],
  ]);
  assert.deepEqual(api.asked, [
    // First frame 5 s in: Opening is in progress at its 0; the rest 5 s earlier on its clock.
    { uuid: "ps-uuid-1", chapters: [{ timecode: 0, title: "Opening" }, { timecode: 1195, title: "The first subject" }] },
    // From 30 min: the first subject is in progress; Questions at 15 min into it.
    { uuid: "ps-uuid-2", chapters: [{ timecode: 0, title: "The first subject" }, { timecode: 900, title: "Questions" }] },
  ]);
  assert.ok(lines.some((l) => l.includes("site:") && l.includes('"written":2')), lines.join("\n"));
});

test("a second call replaces the stream's chapters", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const api = fakeStreamApi();
  await storeStreamChapters(q, YT, BLOCK, api.push);
  const r = await storeStreamChapters(q, YT, "0:00 Opening\n0:30:00 Something else\n0:50:00 Goodbye", api.push);
  assert.deepEqual(r, { streamId: "ps-a", stored: 3, pieces: 2, written: 2 });
  const rows = (await q(`SELECT at, title FROM stream.stream_chapters WHERE stream_id = 'ps-a' ORDER BY at`)).rows;
  assert.deepEqual(rows.map((x) => [new Date(x.at).toISOString(), x.title]), [
    [plus(0), "Opening"], [plus(1800), "Something else"], [plus(3000), "Goodbye"],
  ]);
});

test("no stream with that recording, a block that is not a chapter list, or a missing recording: nothing stored or sent", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const api = fakeStreamApi();
  assert.equal(await storeStreamChapters(q, { platform: "youtube", recordingId: "psnobody001" }, BLOCK, api.push), null);
  assert.equal(await storeStreamChapters(q, YT, "not chapters", api.push), null);
  await q(`UPDATE stream.recording_pieces SET present = false WHERE recording_id = 'ps-uuid-2'`);
  await storeStreamChapters(q, YT, BLOCK, api.push);
  assert.deepEqual(api.asked.map((a) => a.uuid), ["ps-uuid-1"], "a recording PeerTube no longer has is not written");
});

test("a stream's page: its pieces and chapters on the stream's clock; PeerTube's only while PeerTube is on", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  await storeStreamChapters(q, YT, BLOCK, fakeStreamApi().push);
  const on = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "A made-up title", duration: null, when: null }], true);
  assert.ok(on);
  assert.equal(on.title, "A made-up title");
  assert.equal(on.length, 3600);
  assert.deepEqual(on.pieces, [
    // YouTube reported its start 5.8 s after its first frame (the world's row): the first frame is the stream's zero.
    { platform: "youtube", recordingId: "psvideo0001", at: 0, length: null },
    { platform: "peertube", recordingId: "ps-uuid-1", at: 5, length: 1500 },
    { platform: "peertube", recordingId: "ps-uuid-2", at: 1800, length: 1800 },
  ]);
  assert.deepEqual(on.chapters, [{ t: 0, title: "Opening" }, { t: 1200, title: "The first subject" }, { t: 2700, title: "Questions" }]);
  const off = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "", duration: null, when: null }], false);
  assert.deepEqual(off?.pieces.map((p) => p.platform), ["youtube"]);
  assert.equal(off?.title, "Nov 2, 2026", "no title known: its date");
  assert.equal(await loadPastStream(q, "ps-nothing", [], true), null);
});

test("search what was said: every speaker's lines that hold the words, each at its moment minus the stream's zero; no transcript, no box", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const mirror = [{ id: "psvideo0001", title: "", duration: null, when: null }];
  assert.deepEqual((await loadPastStream(q, "ps-a", mirror, true))?.transcriptLangs, [], "nothing kept: the band draws no search box");
  // The signal started 40 s before the session row: the stream's zero, as the player seeks.
  await q(`UPDATE stream.sessions SET signal_started_at = $1, signal_ended_at = $2, signal_from = 'encoder' WHERE stream_id = 'ps-a'`, [plus(-40), plus(3590)]);
  await q(`INSERT INTO stream.transcripts (stream_id, language) VALUES ('ps-a', 'en')`);
  await q(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
    ('ps-a', 'en', $1, $2, NULL, 'The made-up bridge plan comes first.'),
    ('ps-a', 'en', $3, $4, 'guest', 'A BRIDGE is only as good as its plan.'),
    ('ps-a', 'en', $5, $6, 'video', 'Nothing about that here.'),
    ('ps-a', 'en', $7, $8, 'bot voice', 'Thanks for the bridge fund, 100% of it.')`,
    [plus(20), plus(23), plus(600.5), plus(603), plus(700), plus(702), plus(1800), plus(1803)]);
  assert.deepEqual((await loadPastStream(q, "ps-a", mirror, true))?.transcriptLangs, ["en"]);

  const search = (id: string, words: string) => searchTranscript(q, id, mirror, true, words);
  const found = await search("ps-a", "bridge");
  assert.deepEqual(found, {
    count: 3,
    results: [
      { t: 60, speaker: null, text: "The made-up bridge plan comes first." },
      { t: 640.5, speaker: "guest", text: "A BRIDGE is only as good as its plan." },
      { t: 1840, speaker: "bot voice", text: "Thanks for the bridge fund, 100% of it." },
    ],
  });
  // LIKE's own characters are the words, never a pattern.
  assert.deepEqual((await search("ps-a", "0%"))?.results.map((r) => r.t), [1840]);
  assert.equal((await search("ps-a", "_"))?.count, 0);
  assert.equal(await search("ps-nothing", "bridge"), null, "no such stream");

  // The reading text (v210): found by what was heard or by what is read, the reading text shown; a
  // line with no word kept never; a translation not searched (one hit per line said).
  await q(`UPDATE stream.transcript_lines SET reading_text = 'The made-up "bridge" plan comes first?' WHERE stream_id = 'ps-a' AND text LIKE 'The made-up%'`);
  await q(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text, reading_text) VALUES
    ('ps-a', 'en', $1, $2, NULL, 'uh bridge', '')`, [plus(30), plus(31)]);
  await q(`INSERT INTO stream.transcripts (stream_id, language) VALUES ('ps-a', 'es')`);
  await q(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
    ('ps-a', 'es', $1, $2, NULL, 'El plan del bridge.')`, [plus(20), plus(23)]);
  const read = await search("ps-a", "bridge");
  assert.equal(read?.count, 3);
  assert.equal(read?.results[0]?.text, 'The made-up "bridge" plan comes first?');
  assert.deepEqual((await search("ps-a", '"bridge"'))?.results.map((r) => r.t), [60], "found by the reading text");

  // Spoken Spanish: its transcript comes first and is the one searched; English is a translation.
  assert.deepEqual((await loadPastStream(q, "ps-a", mirror, true))?.transcriptLangs, ["en", "es"], "by default English first");
  assert.deepEqual((await loadPastStream(q, "ps-a", mirror, true, undefined, "es"))?.transcriptLangs, ["es", "en"]);
  const spanish = await searchTranscript(q, "ps-a", mirror, true, "bridge", "es");
  assert.deepEqual(spanish?.results.map((r) => r.text), ["El plan del bridge."]);
});

test("the subtitles' read: the lines said during a window of the stream's clock, in one language, a line reaching in from before included", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const mirror = [{ id: "psvideo0001", title: "", duration: null, when: null }];
  // The signal started 40 s before the session row: the stream's zero.
  await q(`UPDATE stream.sessions SET signal_started_at = $1, signal_ended_at = $2, signal_from = 'encoder' WHERE stream_id = 'ps-a'`, [plus(-40), plus(3590)]);
  await q(`INSERT INTO stream.transcripts (stream_id, language) VALUES ('ps-a', 'en'), ('ps-a', 'de')`);
  await q(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
    ('ps-a', 'en', $1, $2, NULL, 'Ends before the window.'),
    ('ps-a', 'en', $3, $4, NULL, 'Reaches into the window.'),
    ('ps-a', 'en', $5, $6, 'guest', 'Inside the window.'),
    ('ps-a', 'en', $7, $8, 'bot voice', 'Starts at its end.'),
    ('ps-a', 'de', $5, $6, NULL, 'Im Fenster.')`,
    [plus(50), plus(58), plus(78), plus(82.5), plus(100), plus(103), plus(200), plus(204)]);
  const stream = await loadPastStream(q, "ps-a", mirror, true);
  assert.ok(stream);
  assert.deepEqual(stream.transcriptLangs, ["en", "de"], "English first");
  // [120, 240) of the stream's clock = [80, 200) of the session row's.
  const en = await transcriptWindow(q, "ps-a", stream.zero, { from: 120, to: 240 }, "en");
  assert.deepEqual(en, [
    { a: 118, b: 122.5, speaker: null, text: "Reaches into the window." },
    { a: 140, b: 143, speaker: "guest", text: "Inside the window." },
  ]);
  assert.deepEqual((await transcriptWindow(q, "ps-a", stream.zero, { from: 120, to: 240 }, "de")).map((l) => l.text), ["Im Fenster."]);
  assert.deepEqual(await transcriptWindow(q, "ps-a", stream.zero, { from: 120, to: 240 }, "fr"), [], "a language not kept: nothing");
  // A line kept with its word starts (v209) carries them; one without has no `w` at all.
  await q(`UPDATE stream.transcript_lines SET word_starts = '{0,900,1700}' WHERE stream_id = 'ps-a' AND text = 'Inside the window.'`);
  const timed = await transcriptWindow(q, "ps-a", stream.zero, { from: 120, to: 240 }, "en");
  assert.deepEqual(timed, [
    { a: 118, b: 122.5, speaker: null, text: "Reaches into the window." },
    { a: 140, b: 143, speaker: "guest", text: "Inside the window.", w: [0, 900, 1700] },
  ]);
  assert.ok(!("w" in timed[0]!), "no word starts: no w key");
});

test("search opens exactly the streams the player opens: a kept transcript with no recording to play answers as an unknown stream does", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  // A stream whose only recording is a YouTube one out of the owner's playlist, one whose PeerTube
  // recordings play only while PeerTube is on, and one still live: each with a kept transcript.
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('ps-hidden', $1, $2), ('ps-pt', $1, $2)`, [plus(7200), plus(9000)]);
  await q(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ('ps-live', $1)`, [plus(9600)]);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES
    ('ps-hidden', 'youtube', 'pshidden001', $1, 1800), ('ps-pt', 'peertube', 'ps-uuid-pt', $1, 1800), ('ps-live', 'twitch', 'ps-tw-live', $2, NULL)`,
    [plus(7200), plus(9600)]);
  for (const id of ["ps-hidden", "ps-pt", "ps-live"]) {
    await q(`INSERT INTO stream.transcripts (stream_id, language) VALUES ($1, 'en')`, [id]);
    await q(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES ($1, 'en', $2, $3, NULL, 'A made-up secret line.')`,
      [id, plus(9700), plus(9702)]);
  }
  const mirror = [{ id: "psvideo0001", title: "", duration: null, when: null }];
  const unknown = await searchTranscript(q, "ps-nothing", mirror, true, "secret");
  assert.equal(unknown, null);
  for (const [id, peertube] of [["ps-hidden", true], ["ps-pt", false], ["ps-live", true]] as const) {
    assert.equal(await loadPastStream(q, id, mirror, peertube), null, `${id}: the player cannot open it`);
    assert.deepEqual(await searchTranscript(q, id, mirror, peertube, "secret"), unknown, `${id}: search answers as for an unknown stream`);
  }
  // The same PeerTube stream once PeerTube is on: both open it.
  assert.deepEqual((await loadPastStream(q, "ps-pt", mirror, true))?.transcriptLangs, ["en"]);
  assert.equal((await searchTranscript(q, "ps-pt", mirror, true, "secret"))?.count, 1);
});

test("the clock: the stream's zero is its signal start, each recording sits at its own first frame, never at the session row's start", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  // The session row opened 40 s after the signal started; the signal ran 3,630 s.
  await q(`UPDATE stream.sessions SET signal_started_at = $1, signal_ended_at = $2, signal_from = 'encoder' WHERE stream_id = 'ps-a'`,
    [plus(-40), plus(3590)]);
  // YouTube chapters are positions in YouTube's recording, whose first frame is START.
  await storeStreamChapters(q, YT, BLOCK, fakeStreamApi().push);
  const page = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "", duration: null, when: null }], true);
  assert.equal(page?.length, 3630);
  assert.deepEqual(page?.pieces.map((p) => [p.recordingId, Math.round(p.at * 10) / 10]), [
    ["psvideo0001", 40], ["ps-uuid-1", 45], ["ps-uuid-2", 1840],
  ]);
  assert.deepEqual(page?.chapters.map((c) => c.t), [40, 1240, 2740]);
  // A recording its platform has not said the start of is not played.
  await q(`UPDATE stream.recording_pieces SET reported_start_at = NULL WHERE recording_id = 'ps-uuid-1'`);
  const later = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "", duration: null, when: null }], true);
  assert.deepEqual(later?.pieces.map((p) => p.recordingId), ["psvideo0001", "ps-uuid-2"]);
});

test("a recording placed by its sound sits at its measured first frame on the page, in its chapters and in the clock's lookups; one not measured as before", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  // ps-uuid-1 heard 2 s later than the figure puts it: its first frame 7 s in, not 5.
  await q(`UPDATE stream.recording_pieces SET first_frame_at = $1, first_frame_by = 'sound', first_frame_margin_s = 0.05 WHERE recording_id = 'ps-uuid-1'`, [plus(7)]);
  const page = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "", duration: null, when: null }], true);
  assert.deepEqual(page?.pieces.map((p) => [p.recordingId, p.at]), [["psvideo0001", 0], ["ps-uuid-1", 7], ["ps-uuid-2", 1800]]);
  const one = page!.recordings.find((r) => r.recordingId === "ps-uuid-1")!;
  assert.equal(one.firstFrame, ms(plus(7)), "the page's recording carries it");
  assert.equal(page!.recordings.find((r) => r.recordingId === "ps-uuid-2")!.firstFrame, null);
  // A minute in, PeerTube's first piece is 53 s in, not 55.
  const held = STREAM_CLOCK.recordingAt(page!.recordings, ms(plus(60)), "peertube");
  assert.ok(held?.recording === one);
  assert.equal(held?.position, 53);
  // Its chapters are cut from the measured first frame: 1,193 s, not 1,195.
  const api = fakeStreamApi();
  await storeStreamChapters(q, YT, BLOCK, api.push);
  assert.deepEqual(api.asked.find((a) => a.uuid === "ps-uuid-1")?.chapters, [{ timecode: 0, title: "Opening" }, { timecode: 1193, title: "The first subject" }]);
});

test("a YouTube recording the site has no YouTube word for yet (its stand-in, marked unsure) still plays, placed by the stand-in like any YouTube start", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  // As the clock's sweep writes it with no YouTube key, and v201 for the rows it found.
  await q(`UPDATE stream.recording_pieces SET reported_start_at = $1, unsure = true WHERE recording_id = 'psvideo0001'`, [START]);
  const page = await loadPastStream(q, "ps-a", [{ id: "psvideo0001", title: "", duration: null, when: null }], false);
  assert.deepEqual(page?.pieces.map((p) => [p.recordingId, Math.round(p.at * 10) / 10]), [["psvideo0001", -5.8]]);
});

test("a stream still live, or with no recording to play, has no page", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('ps-live', now() - interval '1 hour', NULL), ('ps-bare', $1, $2)`,
    [plus(-86400), plus(-80000)]);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ('ps-live', 'peertube', 'ps-uuid-live', now(), 60)`);
  assert.equal(await loadPastStream(q, "ps-live", [], true), null);
  assert.equal(await loadPastStream(q, "ps-bare", [], true), null);
  // The offline player's last stream is asked the same gate: what has no page is not a Replay.
  assert.equal(await canOpenPastStream(q, "ps-live", [], true), false);
  assert.equal(await canOpenPastStream(q, "ps-bare", [], true), false);
  const mirror: Vod[] = [{ id: "psvideo0001", title: "A made-up title", duration: null, when: null }];
  assert.equal(await canOpenPastStream(q, "ps-a", mirror, true), (await loadPastStream(q, "ps-a", mirror, true)) !== null);
  assert.equal(await canOpenPastStream(q, "ps-a", mirror, true), true);
});

test("the list: the site's streams newest first with a title the site knows, then the mirror's rows it does not hold", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  // A later stream with only a PeerTube recording and a title set through the site before it.
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('ps-b', $1, $2)`, [plus(86400), plus(86400 + 5400)]);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ('ps-b', 'peertube', 'ps-uuid-b', $1, 5400)`, [plus(86400)]);
  await q(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@casey:site.test', 'Casey') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO site.stream_title_sets (platform, title, matrix_id, set_at) VALUES ('twitch', 'A title set on the site', '@casey:site.test', $1)`, [plus(80000)]);
  const mirror: Vod[] = [
    { id: "psvideo0001", title: "The recording's title on YouTube", duration: "1:00:00", when: "1 month ago" },
    { id: "psolder0001", title: "An older stream", duration: "2:00:00", when: "2 months ago" },
  ];
  const rows = (await listPastStreams(q, mirror, true)).filter((v) => v.id.startsWith("stream:ps-") || v.id.startsWith("ps"));
  assert.deepEqual(rows.map((v) => [v.id, v.title, v.duration, v.streamId ?? null, v.youtubeId ?? null]), [
    ["stream:ps-b", "A title set on the site", "1:30:00", "ps-b", null],
    ["stream:ps-a", "The recording's title on YouTube", "1:00:00", "ps-a", "psvideo0001"],
    ["psolder0001", "An older stream", "2:00:00", null, null],
  ]);
  const off = (await listPastStreams(q, mirror, false)).map((v) => v.id);
  assert.ok(off.includes("stream:ps-a") && !off.includes("stream:ps-b"), "PeerTube off: a stream with only PeerTube is not listed");
});

test("the list's rows carry their still and the platforms holding a recording, all from one query", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('ps-b', $1, $2)`, [plus(86400), plus(86400 + 5400)]);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ('ps-b', 'peertube', 'ps-uuid-b', $1, 5400)`, [plus(86400)]);
  const mirror: Vod[] = [
    { id: "psvideo0001", title: "The recording's title on YouTube", duration: "1:00:00", when: null },
    { id: "psolder0001", title: "An older stream", duration: "2:00:00", when: null },
  ];
  let asked = 0;
  const counted = (sql: string, params?: unknown[]) => { asked++; return q(sql, params); };
  const rows = (await listPastStreams(counted, mirror, true)).filter((v) => v.id.startsWith("stream:ps-") || v.id.startsWith("ps"));
  assert.equal(asked, 1, "one query for the whole list, never one per row");
  assert.deepEqual(rows.map((v) => [v.id, vodStill(v), [...vodPlatforms(v)]]), [
    ["stream:ps-b", null, ["peertube"]],
    ["stream:ps-a", "https://i.ytimg.com/vi/psvideo0001/mqdefault.jpg", ["peertube", "youtube"]],
    ["psolder0001", "https://i.ytimg.com/vi/psolder0001/mqdefault.jpg", ["youtube"]],
  ]);
  // PeerTube off: ps-a holds only its YouTube recording as far as the player is concerned.
  const off = (await listPastStreams(q, mirror, false)).find((v) => v.id === "stream:ps-a");
  assert.deepEqual(off && vodPlatforms(off), ["youtube"]);
});

test("a YouTube recording the owner took out of the playlist (not in the mirror) is not played: no row, no page", async (t) => {
  if (skipNoDb(t)) return;
  const { q } = await world(t);
  const other: Vod[] = [{ id: "psother0001", title: "Another stream", duration: null, when: null }];
  // PeerTube off: the YouTube piece is ps-a's only recording.
  assert.equal(await loadPastStream(q, "ps-a", other, false), null);
  const ids = (await listPastStreams(q, other, false)).map((v) => v.id);
  assert.ok(!ids.includes("stream:ps-a"), "not listed");
  // PeerTube on: the stream plays from PeerTube alone, and its row has no YouTube still.
  const page = await loadPastStream(q, "ps-a", other, true);
  assert.deepEqual(page?.pieces.map((p) => p.platform), ["peertube", "peertube"]);
  const row = (await listPastStreams(q, other, true)).find((v) => v.id === "stream:ps-a");
  assert.equal(row?.youtubeId, null);
});
