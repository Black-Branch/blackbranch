// POST /api/internal/recording/captions: stream-api hands a stream's YouTube recording its WebVTT
// track. The handler runs here against the real modules (the route and streamInfoPlatforms.ts's
// writeVideoCaptions) over a SCRIPTED YouTube: no call leaves the process. Insert when the site has
// no track of that language, update its own, never touch a track it did not write, the units
// counted, a spent day latched, a link without `youtube.force-ssl` told to link again, the secret.
// Run: env -u DATABASE_URL node --test app/api/internal/recording/captions.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { captionsPostResponse } from "../../../lib/recordingCaptionsRoute.ts";
import type { ChaptersContext } from "../../../lib/recordingChaptersRoute.ts";
import { SITE_TRACK_NAME, type InfoDeps } from "../../../lib/streamInfoPlatforms.ts";
import { OWNER_WRITE_SCOPES, YT_CAPTIONS_SCOPE, type InfoLinks } from "../../../lib/streamInfo.ts";

const SECRET = "test-internal-secret";
const CHANNEL = "UCexample0001";
const VIDEO = "vid00000001";
const VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<v guest>Hello from a made-up guest.\n";

type Call = { method: string; url: string; headers: Record<string, string>; body: string };
type Reply = { status: number; body?: unknown };

function scripted(script: [string, Reply][]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ method, url, headers, body: typeof init?.body === "string" ? init.body : "" });
    const hit = script.find(([k]) => { const [m, p] = k.split(" "); return m === method && url.startsWith(p!); });
    if (!hit) throw new Error(`unscripted ${method} ${url}`);
    return new Response(JSON.stringify(hit[1].body ?? {}), { status: hit[1].status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const LIST = "GET https://www.googleapis.com/youtube/v3/captions";
const INSERT = "POST https://www.googleapis.com/upload/youtube/v3/captions";
const UPDATE = "PUT https://www.googleapis.com/upload/youtube/v3/captions";
const asr = { id: "cap-asr", snippet: { name: "", language: "en", trackKind: "asr" } };
const foreign = { id: "cap-hand", snippet: { name: "Made by hand", language: "en", trackKind: "standard" } };
const ours = (language = "en") => ({ id: `cap-ours-${language}`, snippet: { name: SITE_TRACK_NAME, language, trackKind: "standard" } });
const listed = (...items: unknown[]): Reply => ({ status: 200, body: { items } });

const BOTH = `${OWNER_WRITE_SCOPES.youtube} ${YT_CAPTIONS_SCOPE}`;
const linksWith = (scope: string): InfoLinks => ({ youtube: [{ accountId: CHANNEL, scope, refreshFailed: false }] });

async function run(script: [string, Reply][], o: { body?: unknown; scope?: string; spentUntil?: number | null; ctx?: null; trackName?: string | null } = {}) {
  const t = scripted(script);
  const quota = { noted: 0 };
  const d: InfoDeps = {
    fetch: t.fetch, now: () => Date.parse("2026-12-06T12:00:00Z"),
    userToken: async (p, account) => `user-${p}-${account}`, appToken: async () => null, twitchClientId: "",
    repo: async () => null, noteYoutubeQuota: () => { quota.noted++; },
  };
  const ctx: ChaptersContext = { d, channelId: CHANNEL, links: linksWith(o.scope ?? BOTH), spentUntil: o.spentUntil ?? null };
  const lines: string[] = [];
  const log = { info: (s: string) => { lines.push(s); }, error: (s: string) => { lines.push(s); } };
  const req = new Request("http://site.test/api/internal/recording/captions", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
    body: JSON.stringify(o.body ?? { videoId: VIDEO, language: "en", vtt: VTT }),
  });
  const res = await captionsPostResponse(req, {
    secret: SECRET, context: async () => (o.ctx === null ? null : ctx), log,
    ...(o.trackName !== undefined ? { trackName: () => o.trackName ?? null } : {}),
  });
  return { res, json: (await res.json()) as { outcome?: string; words?: string; units?: number }, calls: t.calls, quota, lines };
}

test("the track name setting: the upload is named by it, and the site's own track is found by it", async () => {
  const named = { id: "cap-named", snippet: { name: "Casey's subtitles", language: "en", trackKind: "standard" } };
  const ins = await run([[LIST, listed(ours())], [INSERT, { status: 200, body: { id: "cap-new" } }]], { trackName: "Casey's subtitles" });
  assert.equal(ins.json.outcome, "written");
  const post = ins.calls.find((c) => c.method === "POST")!;
  assert.ok(post.body.includes(JSON.stringify({ snippet: { videoId: VIDEO, language: "en", name: "Casey's subtitles", isDraft: false } })), "inserted under the setting's name");
  assert.ok(!ins.calls.some((c) => c.method === "PUT"), "a track of the old name is not the site's any more");
  const upd = await run([[LIST, listed(ours(), named)], [UPDATE, { status: 200, body: { id: "cap-named" } }]], { trackName: "Casey's subtitles" });
  assert.ok(upd.calls.find((c) => c.method === "PUT")!.body.includes('"id":"cap-named"'), "the track of that name is updated");
  for (const blank of ["  ", null]) {
    const r = await run([[LIST, listed()], [INSERT, { status: 200, body: { id: "cap-new" } }]], { trackName: blank });
    assert.ok(r.calls.find((c) => c.method === "POST")!.body.includes(`"name":"${SITE_TRACK_NAME}"`), "blank: the default name");
  }
});

test("no track of ours (YouTube's automatic one and a hand-made one there): ours is inserted, theirs untouched", async () => {
  const r = await run([[LIST, listed(asr, foreign)], [INSERT, { status: 200, body: { id: "cap-new" } }]]);
  assert.equal(r.res.status, 200);
  assert.equal(r.json.outcome, "written");
  assert.equal(r.json.units, 450, "captions.list 50 + captions.insert 400");
  const list = r.calls[0]!;
  assert.match(list.url, new RegExp(`[?&]videoId=${VIDEO}(&|$)`));
  assert.equal(list.headers.authorization, `Bearer user-youtube-${CHANNEL}`);
  const ins = r.calls.find((c) => c.method === "POST")!;
  assert.match(ins.url, /[?&]uploadType=multipart(&|$)/);
  assert.match(ins.headers["content-type"]!, /^multipart\/related; boundary=/);
  assert.ok(ins.body.includes(JSON.stringify({ snippet: { videoId: VIDEO, language: "en", name: SITE_TRACK_NAME, isDraft: false } })));
  assert.ok(ins.body.includes(VTT), "the WebVTT file is the upload's media part");
  assert.equal(r.calls.length, 2, "nothing touches cap-asr or cap-hand");
  assert.ok(!r.calls.some((c) => /cap-(asr|hand)/.test(c.url + c.body)));
});

test("our track of that language is there: it is updated in place, nothing inserted", async () => {
  const r = await run([[LIST, listed(asr, ours("es"), ours("en"), foreign)], [UPDATE, { status: 200, body: { id: "cap-ours-en" } }]]);
  assert.equal(r.json.outcome, "written");
  assert.equal(r.json.units, 500, "captions.list 50 + captions.update 450");
  const put = r.calls.find((c) => c.method === "PUT")!;
  assert.ok(put.body.includes(JSON.stringify({ id: "cap-ours-en", snippet: { isDraft: false } })));
  assert.ok(put.body.includes(VTT));
  assert.equal(r.calls.filter((c) => c.method === "POST").length, 0);
});

test("a link with only `youtube` (made before subtitles): told to link again, YouTube asked nothing", async () => {
  const r = await run([], { scope: OWNER_WRITE_SCOPES.youtube });
  assert.equal(r.json.outcome, "failed");
  assert.match(r.json.words!, /Link YouTube again/);
  assert.equal(r.calls.length, 0);
});

test("units: a spent day asks YouTube nothing; YouTube saying it is spent latches the day", async () => {
  const spent = await run([], { spentUntil: Date.parse("2026-12-07T08:00:00Z") });
  assert.equal(spent.json.outcome, "failed");
  assert.match(spent.json.words!, /allowance/);
  assert.equal(spent.calls.length, 0);

  const quotaErr = { status: 403, body: { error: { code: 403, errors: [{ domain: "youtube.quota", reason: "quotaExceeded" }] } } };
  const r = await run([[LIST, listed()], [INSERT, quotaErr]]);
  assert.equal(r.json.outcome, "failed");
  assert.match(r.json.words!, /allowance/);
  assert.equal(r.quota.noted, 1);
});

test("no streamer, missing or wrong secret, a malformed body: said or refused, YouTube asked nothing", async () => {
  const none = await run([], { ctx: null });
  assert.equal(none.json.outcome, "failed");
  assert.equal(none.calls.length, 0);
  for (const body of [{ videoId: VIDEO, language: "en" }, { videoId: "../x", language: "en", vtt: VTT }, { videoId: VIDEO, language: "English", vtt: VTT }, { videoId: VIDEO, language: "en", vtt: "not a track" }]) {
    const r = await run([], { body });
    assert.equal(r.res.status, 400, JSON.stringify(body));
    assert.equal(r.calls.length, 0);
  }
  for (const auth of [null, "Bearer wrong"]) {
    const req = new Request("http://site.test/api/internal/recording/captions", {
      method: "POST", body: JSON.stringify({ videoId: VIDEO, language: "en", vtt: VTT }), headers: auth ? { authorization: auth } : {},
    });
    const res = await captionsPostResponse(req, { secret: SECRET, context: async () => { throw new Error("must not be asked"); }, log: console });
    assert.equal(res.status, 401);
  }
});

test("one journal line per call: the video id, the outcome and the units, never the subtitles", async () => {
  const r = await run([[LIST, listed()], [INSERT, { status: 200, body: { id: "cap-new" } }]]);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0]!, new RegExp(`${VIDEO} en written units=450`));
  assert.doesNotMatch(r.lines[0]!, /made-up guest/);
});
