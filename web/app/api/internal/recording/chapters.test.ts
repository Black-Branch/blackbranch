// POST /api/internal/recording/chapters: the owner's tooling writes a recording's chapters into its
// YouTube description. The handler runs here against the real modules (the description function and
// the YouTube calls of streamInfoPlatforms.ts) over a SCRIPTED transport: no call leaves the process.
// Written, unchanged (no update call), not the owner's video, the secret, the snippet sent back as
// read, and YouTube's refusals each in their own words with nothing written.
// Run: env -u DATABASE_URL node --test app/api/internal/recording/chapters.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { chaptersPostResponse, type ChaptersContext } from "../../../lib/recordingChaptersRoute.ts";
import type { InfoDeps } from "../../../lib/streamInfoPlatforms.ts";
import { OWNER_WRITE_SCOPES, type InfoLinks } from "../../../lib/streamInfo.ts";

const SECRET = "test-internal-secret";
const CHANNEL = "UCexample0001";
const VIDEO = "vid00000001";
const BLOCK = "0:00 Opening\n0:12:30 The first subject\n1:05:00 Questions";

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
type Reply = { status: number; body?: unknown } | (() => never);

function scripted(script: [string, Reply][]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const raw = init?.body;
    calls.push({ method, url, headers, body: typeof raw === "string" && raw ? JSON.parse(raw) : null });
    const hit = script.find(([k]) => { const [m, p] = k.split(" "); return m === method && url.startsWith(p!); });
    if (!hit) throw new Error(`unscripted ${method} ${url}`);
    const r = hit[1];
    if (typeof r === "function") r();
    const { status, body } = r as { status: number; body?: unknown };
    return new Response(JSON.stringify(body ?? {}), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const SNIPPET = {
  publishedAt: "2026-12-05T03:00:00Z", channelId: CHANNEL, title: "A made-up stream title", description: "Tonight's recording.",
  categoryId: "25", tags: ["news", "talk"], defaultLanguage: "en", liveBroadcastContent: "none",
};
const video = (snippet: Record<string, unknown> = SNIPPET, status: Record<string, unknown> = { uploadStatus: "processed" }) =>
  ({ status: 200, body: { items: [{ id: VIDEO, snippet, status }] } });
const LIST = "GET https://www.googleapis.com/youtube/v3/videos";
const UPDATE = "PUT https://www.googleapis.com/youtube/v3/videos";

const links: InfoLinks = { youtube: [{ accountId: CHANNEL, scope: OWNER_WRITE_SCOPES.youtube, refreshFailed: false }] };

function context(t: ReturnType<typeof scripted>, over: Partial<ChaptersContext> = {}) {
  const quota = { noted: 0 };
  const d: InfoDeps = {
    fetch: t.fetch, now: () => Date.parse("2026-12-06T12:00:00Z"),
    userToken: async (p, account) => `user-${p}-${account}`, appToken: async () => null, twitchClientId: "",
    repo: async () => null, noteYoutubeQuota: () => { quota.noted++; },
  };
  const ctx: ChaptersContext = { d, channelId: CHANNEL, links, spentUntil: null, ...over };
  return { ctx, quota };
}

function journal() {
  const lines: string[] = [];
  return { lines, log: { info: (s: string) => { lines.push(s); }, error: (s: string) => { lines.push(s); } } };
}

const post = (body: unknown, auth: string | null = `Bearer ${SECRET}`) =>
  new Request("http://site.test/api/internal/recording/chapters", {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
  });

async function run(script: [string, Reply][], body: unknown = { videoId: VIDEO, block: BLOCK }, over: Partial<ChaptersContext> | null = {}) {
  const t = scripted(script);
  const { ctx, quota } = context(t, over ?? {});
  const j = journal();
  const res = await chaptersPostResponse(post(body), { secret: SECRET, context: async () => (over === null ? null : ctx), log: j.log });
  return { res, json: (await res.json()) as { outcome?: string; words?: string; units?: number; error?: string }, calls: t.calls, quota, lines: j.lines };
}

test("written: the description gets the block, everything else in the snippet goes back exactly as read", async () => {
  const r = await run([[LIST, video()], [UPDATE, { status: 200, body: { id: VIDEO } }]]);
  assert.equal(r.res.status, 200);
  assert.equal(r.json.outcome, "written");
  assert.equal(r.json.units, 51, "videos.list 1 + videos.update 50");
  const put = r.calls.find((c) => c.method === "PUT")!;
  assert.match(put.url, /[?&]part=snippet(&|$)/);
  assert.equal(put.headers.authorization, `Bearer user-youtube-${CHANNEL}`);
  assert.deepEqual(put.body, { id: VIDEO, snippet: { ...SNIPPET, description: `Tonight's recording.\n\nChapters:\n${BLOCK}` } });
  const list = r.calls.find((c) => c.method === "GET")!;
  assert.match(list.url, new RegExp(`[?&]id=${VIDEO}(&|$)`));
});

test("unchanged: the same list again makes no update call", async () => {
  const r = await run([[LIST, video({ ...SNIPPET, description: `Tonight's recording.\n\nChapters:\n${BLOCK}` })]]);
  assert.equal(r.res.status, 200);
  assert.equal(r.json.outcome, "unchanged");
  assert.equal(r.json.units, 1);
  assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
});

test("unchanged on a CRLF description too: no update call", async () => {
  const r = await run([[LIST, video({ ...SNIPPET, description: `Tonight's recording.\r\n\r\nChapters:\r\n${BLOCK.replace(/\n/g, "\r\n")}` })]]);
  assert.equal(r.json.outcome, "unchanged");
  assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
});

test("`replaces` proves the earlier block: replaced in place, the rest of the description kept", async () => {
  const newer = "0:00 Opening\n0:20:00 Another subject\n1:10:00 Questions";
  const before = `Tonight's recording.\n\nChapters:\n${BLOCK}\n\nMore below.`;
  const r = await run([[LIST, video({ ...SNIPPET, description: before })], [UPDATE, { status: 200, body: { id: VIDEO } }]],
    { videoId: VIDEO, block: newer, replaces: BLOCK });
  assert.equal(r.json.outcome, "written");
  const put = r.calls.find((c) => c.method === "PUT")!;
  assert.equal((put.body as { snippet: { description: string } }).snippet.description, `Tonight's recording.\n\nChapters:\n${newer}\n\nMore below.`);
});

test("a hand-written `Chapters:` block without `replaces`: refused, nothing written", async () => {
  const r = await run([[LIST, video({ ...SNIPPET, description: "Chapters:\n0:00 Hi\n3:00 Topic\n9:00 Bye" })]]);
  assert.equal(r.json.outcome, "refused");
  assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
});

test("a `replaces` that breaks YouTube's rules, or is not text: refused before YouTube is asked", async () => {
  const bad = await run([], { videoId: VIDEO, block: BLOCK, replaces: "0:05 Late\n1:00 A\n2:00 B" });
  assert.equal(bad.json.outcome, "refused");
  assert.equal(bad.calls.length, 0);
  const notText = await run([], { videoId: VIDEO, block: BLOCK, replaces: 5 });
  assert.equal(notText.res.status, 400);
});

test("a video on another channel is refused and nothing is written", async () => {
  const r = await run([[LIST, video({ ...SNIPPET, channelId: "UCsomeoneelse" })]]);
  assert.equal(r.json.outcome, "refused");
  assert.match(r.json.words!, /channel/);
  assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
});

test("the owner's own timestamps: refused, nothing written", async () => {
  const r = await run([[LIST, video({ ...SNIPPET, description: "0:00 Hi\n3:00 Topic\n9:00 Bye" })]]);
  assert.equal(r.json.outcome, "refused");
  assert.match(r.json.words!, /did not write/);
  assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
});

test("a block that breaks YouTube's rules is refused before YouTube is asked", async () => {
  const r = await run([], { videoId: VIDEO, block: "0:05 Late\n1:00 A\n2:00 B" });
  assert.equal(r.json.outcome, "refused");
  assert.match(r.json.words!, /0:00/);
  assert.equal(r.calls.length, 0);
});

test("not found, still processing, still live: each its own reason, nothing written", async () => {
  const cases: [Reply, RegExp][] = [
    [{ status: 200, body: { items: [] } }, /find/],
    [video(SNIPPET, { uploadStatus: "uploaded" }), /processing/],
    [video({ ...SNIPPET, liveBroadcastContent: "live" }), /live/],
  ];
  for (const [reply, why] of cases) {
    const r = await run([[LIST, reply]]);
    assert.notEqual(r.json.outcome, "written");
    assert.match(r.json.words!, why);
    assert.equal(r.calls.filter((c) => c.method !== "GET").length, 0);
  }
});

test("YouTube's refusals: the spent day is latched, a lost scope asks for reconnecting, nothing half-written", async () => {
  const quotaErr = { status: 403, body: { error: { code: 403, errors: [{ domain: "youtube.quota", reason: "quotaExceeded" }] } } };
  const spent = await run([[LIST, quotaErr]]);
  assert.equal(spent.json.outcome, "failed");
  assert.match(spent.json.words!, /allowance/);
  assert.equal(spent.quota.noted, 1);

  const scope = await run([[LIST, video()], [UPDATE, { status: 403, body: { error: { code: 403, message: "Request had insufficientPermissions." } } }]]);
  assert.equal(scope.json.outcome, "failed");
  assert.match(scope.json.words!, /reconnect/i);

  const expired = await run([[LIST, { status: 401, body: {} }]]);
  assert.match(expired.json.words!, /reconnect/i);
  assert.equal(expired.calls.filter((c) => c.method !== "GET").length, 0);
});

test("a day already spent asks YouTube nothing", async () => {
  const r = await run([], undefined, { spentUntil: Date.parse("2026-12-07T08:00:00Z") });
  assert.equal(r.json.outcome, "failed");
  assert.match(r.json.words!, /allowance/);
  assert.equal(r.calls.length, 0);
});

test("no YouTube link (a Black Branch install without one), no channel, no streamer: said, nothing asked", async () => {
  const noLink = await run([], undefined, { links: {} });
  assert.match(noLink.json.words!, /linked/);
  assert.equal(noLink.calls.length, 0);
  const noChannel = await run([], undefined, { channelId: null });
  assert.match(noChannel.json.words!, /YouTube channel/);
  assert.equal(noChannel.calls.length, 0);
  const noStreamer = await run([], undefined, null);
  assert.equal(noStreamer.json.outcome, "failed");
  assert.equal(noStreamer.calls.length, 0);
});

test("missing or wrong secret: 401 like the other internal routes, nothing asked", async () => {
  for (const auth of [null, "Bearer wrong", SECRET, "Bearer "]) {
    let asked = 0;
    const res = await chaptersPostResponse(post({ videoId: VIDEO, block: BLOCK }, auth), { secret: SECRET, context: async () => { asked++; return null; }, log: journal().log });
    assert.equal(res.status, 401, String(auth));
    assert.deepEqual(await res.json(), { error: "unauthorized" });
    assert.equal(asked, 0);
  }
  for (const secret of [undefined, ""]) {
    const res = await chaptersPostResponse(post({ videoId: VIDEO, block: BLOCK }, "Bearer "), { secret, context: async () => null, log: journal().log });
    assert.equal(res.status, 401);
  }
});

test("a body without a video id or block, or with a malformed id: 400, nothing asked", async () => {
  for (const body of ["not json", {}, { videoId: VIDEO }, { videoId: "../x?y", block: BLOCK }, { videoId: VIDEO, block: 5 }]) {
    const r = await run([], body);
    assert.equal(r.res.status, 400, JSON.stringify(body));
    assert.equal(r.calls.length, 0);
  }
});

test("one journal line per call: the video id, the outcome and the units, never the description", async () => {
  const r = await run([[LIST, video()], [UPDATE, { status: 200, body: { id: VIDEO } }]]);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0]!, new RegExp(`${VIDEO}.*written.*units=51`));
  assert.doesNotMatch(r.lines[0]!, /Opening|Tonight/);
});
