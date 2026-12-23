// A stream's chapters against a real Postgres, by every target the store takes (streamChapters.ts):
// by stream id the times count from the player's zero; by a YouTube, Twitch or PeerTube recording id
// from that recording's first frame. A second save replaces, an empty one clears (PeerTube too); the
// Chapters card reads them back in the form it saves. The stream route (streamChaptersRoute.ts) over
// the same store: the secret, a refused block, an unknown stream. The recording route never clears.
//
// Each case is one transaction, rolled back. Stream ids start 'sc-'. Locally:
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/streamChapters.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { storeStreamChapters, streamChaptersBlock, type ChapterTarget, type PieceChapter } from "./streamChapters.ts";
import { streamChaptersPostResponse } from "./streamChaptersRoute.ts";
import { chaptersPostResponse } from "./recordingChaptersRoute.ts";
import { loadPastStream } from "./pastStreams.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

const START = "2026-11-03T20:00:00Z";
const plus = (s: number) => new Date(Date.parse(START) + s * 1000).toISOString();
const BLOCK = "0:00 Opening\n0:20:00 The first subject\n0:45:00 Questions";
const SECRET = "test-internal-secret";

async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  // The signal (the player's zero) started 40 s before START. First frames (config/stream-clock.mjs):
  // YouTube's at START (reported 5.8 s later), Twitch's 10 s in (1.8 s), PeerTube's 5 s in (1.25 s).
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, signal_started_at, signal_ended_at, signal_from, yt_video_id)
           VALUES ('sc-a', $1, $2, $3, $2, 'encoder', 'scvideo0001')`, [START, plus(3600), plus(-40)]);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES
    ('sc-a', 'youtube', 'scvideo0001', $1, NULL),
    ('sc-a', 'twitch', 'sc-twitch-1', $2, 3590),
    ('sc-a', 'peertube', 'sc-uuid-1', $3, 3500)`, [plus(5.8), plus(11.8), plus(6.25)]);
  const asked: { uuid: string; chapters: PieceChapter[] }[] = [];
  const push = async (uuid: string, chapters: PieceChapter[]) => { asked.push({ uuid, chapters }); return true; };
  const stored = async () => (await q(`SELECT at, title FROM stream.stream_chapters WHERE stream_id = 'sc-a' ORDER BY at`)).rows
    .map((r) => [new Date(r.at as Date).toISOString(), r.title]);
  return { q, push, asked, stored };
}

const at = (from: number) => [[plus(from), "Opening"], [plus(from + 1200), "The first subject"], [plus(from + 2700), "Questions"]];

test("each target lands the block on its stream, timed from what it was sent against", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const cases: [ChapterTarget, number][] = [
    [{ streamId: "sc-a" }, -40],
    [{ platform: "youtube", recordingId: "scvideo0001" }, 0],
    [{ platform: "twitch", recordingId: "sc-twitch-1" }, 10],
    [{ platform: "peertube", recordingId: "sc-uuid-1" }, 5],
  ];
  for (const [target, from] of cases) {
    const r = await storeStreamChapters(w.q, target, BLOCK, w.push);
    assert.deepEqual(r, { streamId: "sc-a", stored: 3, pieces: 1, written: 1 }, JSON.stringify(target));
    assert.deepEqual(await w.stored(), at(from), JSON.stringify(target));
  }
});

test("by stream id the player shows the times typed, and the card reads back what it saved", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await storeStreamChapters(w.q, { streamId: "sc-a" }, BLOCK, w.push);
  const page = await loadPastStream(w.q, "sc-a", [{ id: "scvideo0001", title: "A made-up title", duration: null, when: null }], true);
  assert.deepEqual(page?.chapters, [{ t: 0, title: "Opening" }, { t: 1200, title: "The first subject" }, { t: 2700, title: "Questions" }]);
  assert.equal(await streamChaptersBlock(w.q, "sc-a"), "0:00 Opening\n20:00 The first subject\n45:00 Questions");
  // Saved by Twitch's clock, they sit 50 s into the player's; the first line still reads 0:00, so the
  // card saves them back unchanged in form.
  await storeStreamChapters(w.q, { platform: "twitch", recordingId: "sc-twitch-1" }, BLOCK, w.push);
  assert.equal(await streamChaptersBlock(w.q, "sc-a"), "0:00 Opening\n20:50 The first subject\n45:50 Questions");
  assert.equal(await streamChaptersBlock(w.q, "sc-nobody"), null);
});

test("a second save replaces; an empty save clears the site's and PeerTube's", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await storeStreamChapters(w.q, { streamId: "sc-a" }, BLOCK, w.push);
  await storeStreamChapters(w.q, { streamId: "sc-a" }, "0:00 Opening\n0:30:00 Something else\n0:50:00 Goodbye", w.push);
  assert.deepEqual((await w.stored()).map((r) => r[1]), ["Opening", "Something else", "Goodbye"]);
  w.asked.length = 0;
  assert.deepEqual(await storeStreamChapters(w.q, { streamId: "sc-a" }, "  \n", w.push), { streamId: "sc-a", stored: 0, pieces: 1, written: 1 });
  assert.deepEqual(await w.stored(), []);
  assert.deepEqual(w.asked, [{ uuid: "sc-uuid-1", chapters: [] }]);
  assert.equal(await streamChaptersBlock(w.q, "sc-a"), "");
});

test("no such stream or recording, or a block that is not a chapter list: nothing stored or sent", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  assert.equal(await storeStreamChapters(w.q, { streamId: "sc-nobody" }, BLOCK, w.push), null);
  assert.equal(await storeStreamChapters(w.q, { platform: "twitch", recordingId: "sc-twitch-none" }, BLOCK, w.push), null);
  // A PeerTube id is not a YouTube one.
  assert.equal(await storeStreamChapters(w.q, { platform: "youtube", recordingId: "sc-uuid-1" }, BLOCK, w.push), null);
  assert.equal(await storeStreamChapters(w.q, { streamId: "sc-a" }, "not chapters", w.push), null);
  assert.deepEqual(await w.stored(), []);
  assert.deepEqual(w.asked, []);
});

const post = (body: unknown, auth: string | null = `Bearer ${SECRET}`) =>
  new Request("http://site.test/api/internal/stream/chapters", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
  });

test("the stream route: by recording id it stores and answers the counts; no secret, a bad body, a refused block or no stream store nothing", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const lines: string[] = [];
  const deps = {
    secret: SECRET, log: { info: (s: string) => { lines.push(s); }, error: (s: string) => { lines.push(s); } },
    store: (target: ChapterTarget, block: string) => storeStreamChapters(w.q, target, block, w.push),
  };
  const send = async (body: unknown, auth?: string | null) => {
    const res = await streamChaptersPostResponse(post(body, auth), deps);
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  assert.equal((await send({ streamId: "sc-a", block: BLOCK }, null)).status, 401);
  assert.equal((await send({ streamId: "sc-a", block: BLOCK }, "Bearer wrong")).status, 401);
  assert.equal((await send({ streamId: "sc-a", platform: "twitch", recordingId: "sc-twitch-1", block: BLOCK })).status, 400);
  assert.equal((await send({ platform: "kick", recordingId: "x1", block: BLOCK })).status, 400);
  const refused = await send({ streamId: "sc-a", block: "0:05 Late start\n1:00 Next\n2:00 Last" });
  assert.equal(refused.status, 422);
  assert.equal(refused.json.error, "The first chapter must start at 0:00.");
  assert.equal((await send({ streamId: "sc-nobody", block: BLOCK })).status, 404);
  assert.deepEqual(await w.stored(), []);
  const ok = await send({ platform: "twitch", recordingId: "sc-twitch-1", block: BLOCK });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { streamId: "sc-a", stored: 3, pieces: 1, written: 1 });
  assert.deepEqual(await w.stored(), at(10));
  assert.ok(lines.some((l) => l.includes("sc-a") && l.includes("stored=3")) && !lines.some((l) => l.includes("Opening")), lines.join("\n"));
});

test("the recording route never clears the site's chapters with an empty block", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await storeStreamChapters(w.q, { streamId: "sc-a" }, BLOCK, w.push);
  let called = 0;
  const res = await chaptersPostResponse(new Request("http://site.test/api/internal/recording/chapters", {
    method: "POST", body: JSON.stringify({ videoId: "scvideo0001", block: "" }),
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
  }), {
    secret: SECRET, context: async () => null, log: { info: () => {}, error: () => {} },
    store: async (videoId, block) => { called++; return JSON.stringify(await storeStreamChapters(w.q, { platform: "youtube", recordingId: videoId }, block, w.push)); },
  });
  assert.equal(res.status, 503, "the answer stays YouTube's (no streamer set up here)");
  assert.equal(called, 0);
  assert.deepEqual(await w.stored(), at(-40));
});
