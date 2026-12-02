// The fallback playlist's title backfill (task 87, item 3.1; a should-fix from task 84's review).
// Before: every list read took the first five untitled rows, so a video oEmbed never answers for
// (private, removed, embedding off) was asked again on EVERY read — five lookups of up to 4 s each —
// and rows after five such videos never got a title. Now YouTube's "no" is remembered as a stored
// empty marker (no migration; it survives a restart because it is in the row), the list shows such
// a row as its bare id, a timeout or a 5xx is not a "no" and is asked again, and a list read waits at
// most one lookup's time however many are asked.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/loopVideoTitles.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { backfillTitles, shownTitle, titleSaver, TITLE_MISS } from "./loopVideoTitles.ts";
import { youtubeTitleLookup, type TitleLookup } from "./youtubeTitle.ts";

type Row = { id: number; video_id: string; title: string | null };
const rows = (titles: (string | null)[]): Row[] => titles.map((title, i) => ({ id: i + 1, video_id: `vid${String(i).padStart(4, "0")}`, title }));

function deps(answer: (videoId: string) => TitleLookup | Promise<TitleLookup>, over: Partial<Parameters<typeof backfillTitles>[1]> = {}) {
  const asked: string[] = [];
  const saved: [number, string][] = [];
  return {
    asked, saved,
    d: {
      lookup: async (v: string) => { asked.push(v); return answer(v); },
      save: async (id: number, t: string) => { saved.push([id, t]); },
      deadlineMs: 4000, perRead: 5, ...over,
    },
  };
}

test("oEmbed's answer is read three ways: a title, a definite no (4xx), or unknown (timeout, 5xx, 429)", async () => {
  const f = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  assert.deepEqual(await youtubeTitleLookup("dQw4w9WgXcQ", f(200, { title: "A title" })), { kind: "title", title: "A title" });
  assert.deepEqual(await youtubeTitleLookup("dQw4w9WgXcQ", f(200, {})), { kind: "none" }, "answered, but no title");
  for (const s of [400, 401, 403, 404]) assert.deepEqual(await youtubeTitleLookup("dQw4w9WgXcQ", f(s)), { kind: "none" }, String(s));
  for (const s of [429, 500, 503]) assert.deepEqual(await youtubeTitleLookup("dQw4w9WgXcQ", f(s)), { kind: "unknown" }, String(s));
  assert.deepEqual(await youtubeTitleLookup("dQw4w9WgXcQ", (async () => { throw new Error("timeout"); }) as typeof fetch), { kind: "unknown" });
  assert.deepEqual(await youtubeTitleLookup("not an id!", f(200, { title: "x" })), { kind: "none" }, "never asks about a non-id");
});

test("a video YouTube says no to is asked ONCE: its miss is stored, and the next read does not ask again", async () => {
  const list = rows([null, null]);
  const { asked, saved, d } = deps((v) => (v === "vid0000" ? { kind: "none" } : { kind: "title", title: "Second" }));
  await backfillTitles(list, d);
  assert.deepEqual(asked, ["vid0000", "vid0001"]);
  assert.deepEqual(saved, [[1, TITLE_MISS], [2, "Second"]]);
  assert.deepEqual(list.map((r) => shownTitle(r.title)), [null, "Second"], "the miss shows as no title: the bare id");
  // Restart: the next read starts from what the table holds.
  const again = deps(() => { throw new Error("must not ask"); });
  await backfillTitles(rows([TITLE_MISS, "Second"]), again.d);
  assert.deepEqual(again.asked, []);
});

test("rows after five unanswerable videos still get their titles (the next read reaches them)", async () => {
  const table = rows([null, null, null, null, null, null, null]);
  const answer = (v: string): TitleLookup => (Number(v.slice(3)) < 5 ? { kind: "none" } : { kind: "title", title: `T${v}` });
  const first = deps(answer);
  await backfillTitles(table, first.d);
  for (const [id, t] of first.saved) table[id - 1]!.title = t; // what the table now holds
  const second = deps(answer);
  await backfillTitles(table, second.d);
  assert.deepEqual(second.asked, ["vid0005", "vid0006"]);
  assert.deepEqual(table.map((r) => shownTitle(r.title)), [null, null, null, null, null, "Tvid0005", "Tvid0006"]);
});

test("retry: a timeout or a 5xx is not a no — nothing is stored and the next read asks again", async () => {
  const list = rows([null]);
  const a = deps(() => ({ kind: "unknown" }));
  await backfillTitles(list, a.d);
  assert.deepEqual(a.saved, []);
  assert.equal(list[0]!.title, null);
  const b = deps(() => ({ kind: "title", title: "Back" }));
  await backfillTitles(list, b.d);
  assert.deepEqual(b.asked, ["vid0000"]);
  assert.equal(list[0]!.title, "Back");
});

test("a list read waits at most one lookup's time, however many are asked; a late answer is still kept", async () => {
  const list = rows([null, null, null, null, null]);
  let release!: () => void;
  const late = new Promise<void>((r) => { release = r; });
  const { saved, d } = deps(async () => { await late; return { kind: "title", title: "Late" }; }, { deadlineMs: 50 });
  const t0 = Date.now();
  await backfillTitles(list, d);
  const took = Date.now() - t0;
  assert.ok(took < 400, `the read waited ${took} ms`);
  assert.ok(list.every((r) => r.title === null), "the read answers with what it has");
  release();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(saved.length, 5, "the answers that came after the read are saved for the next one");
});

test("a failed save never fails the read", async () => {
  const list = rows([null]);
  const { d } = deps(() => ({ kind: "title", title: "T" }), { save: async () => { throw new Error("db down"); } });
  await backfillTitles(list, d);
  assert.equal(list[0]!.title, "T");
});

test("restart, on a real Postgres: the stored miss is what the next read finds (rolled back)", async (t) => {
  const url = process.env.SQL_PARSE_DATABASE_URL || "";
  if (!url) { assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI"); t.skip("SQL_PARSE_DATABASE_URL not set"); return; }
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query("BEGIN");
    const ids = (await db.query<{ id: number }>(`INSERT INTO site.community_loop_videos (video_id, title, priority)
      VALUES ('t87miss0001', NULL, 901), ('t87titl0001', NULL, 902), ('t87kept0001', 'Kept', 903) RETURNING id`)).rows.map((r) => r.id);
    const read = async () => (await db.query<Row>(`SELECT id, video_id, title FROM site.community_loop_videos WHERE id = ANY($1) ORDER BY priority`, [ids])).rows;
    const first = deps((v) => (v === "t87miss0001" ? { kind: "none" } : { kind: "title", title: "Found" }), { save: titleSaver(db) });
    await backfillTitles(await read(), first.d);
    assert.deepEqual((await read()).map((r) => r.title), [TITLE_MISS, "Found", "Kept"]);
    const second = deps(() => { throw new Error("must not ask"); }, { save: titleSaver(db) });
    await backfillTitles(await read(), second.d);
    assert.deepEqual(second.asked, []);
    // The player's own read shows the miss as no title (streamStatus.ts reads it the same way).
    const shown = (await db.query<{ title: string | null }>(`SELECT NULLIF(title, '') AS title FROM site.community_loop_videos WHERE id = ANY($1) ORDER BY priority`, [ids])).rows;
    assert.deepEqual(shown.map((r) => r.title), [null, "Found", "Kept"]);
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    await db.end();
  }
});
