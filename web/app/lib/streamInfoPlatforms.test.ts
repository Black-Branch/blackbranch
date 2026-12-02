// The Stream info card's platform calls, run against a SCRIPTED transport: no call leaves the
// process. The reads (what each platform has now), the category look-ups, the exact requests a
// send puts on the wire, one platform refusing while the others send, the tick-off, YouTube's
// spent day, and the restart and retry cases.
// Run: node --test app/lib/streamInfoPlatforms.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readPlatforms, resolveCategories, sendPlans, type InfoDeps, type InfoChannels, type AtRepo } from "./streamInfoPlatforms.ts";
import { planAll, OWNER_WRITE_SCOPES, type InfoLinks, type PlatformPlan, type StreamInfoForm } from "./streamInfo.ts";
import { createQuotaLatch } from "./youtubeQuota.ts";

const NOW = Date.parse("2026-11-09T20:00:00Z");
type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
type Reply = { status: number; body?: unknown } | (() => never);
const json = (status: number, body?: unknown): Reply => ({ status, body });

/** A transport answering from a script of `METHOD url-prefix → reply`; the first match wins. */
function scripted(script: [string, Reply][]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const raw = init?.body;
    const body = typeof raw === "string" ? (raw ? JSON.parse(raw) : null) : raw ?? null;
    calls.push({ method, url, headers, body });
    const hit = script.find(([k]) => { const [m, p] = k.split(" "); return m === method && url.startsWith(p!); });
    if (!hit) throw new Error(`unscripted ${method} ${url}`);
    const r = hit[1];
    if (typeof r === "function") r();
    const { status, body: b } = r as { status: number; body?: unknown };
    return new Response(status === 204 ? null : JSON.stringify(b ?? {}), { status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}

const spValue = { $type: "place.stream.livestream", title: "Old", createdAt: "2026-11-09T19:00:00Z", tags: [] as string[] };
function repo(over: Partial<AtRepo> = {}) {
  const puts: { rkey: string; record: Record<string, unknown>; swap: string }[] = [];
  const r: AtRepo = {
    latest: async () => ({ rkey: "3abc", cid: "cid1", value: spValue }),
    put: async (rkey, record, swap) => { puts.push({ rkey, record, swap }); },
    ...over,
  };
  return { r, puts };
}
function deps(t: ReturnType<typeof scripted>, over: Partial<InfoDeps> = {}) {
  const quota = { noted: 0 };
  const sp = repo();
  const d: InfoDeps = {
    fetch: t.fetch,
    now: () => NOW,
    userToken: async (p, account) => `user-${p}-${account}`,
    appToken: async (p) => `app-${p}`,
    twitchClientId: "cid",
    repo: async () => sp.r,
    noteYoutubeQuota: () => { quota.noted++; },
    ...over,
  };
  return { d, quota, sp };
}
const channels: InfoChannels = { twitchId: "100", kickSlug: "casey", youtubeChannelId: "UC1", streamplaceDid: "did:plc:casey" };
const links: InfoLinks = {
  twitch: [{ accountId: "100", scope: `chat:read ${OWNER_WRITE_SCOPES.twitch}`, refreshFailed: false }],
  kick: [{ accountId: "7", scope: `user:read ${OWNER_WRITE_SCOPES.kick}`, refreshFailed: false }],
  youtube: [{ accountId: "UC1", scope: OWNER_WRITE_SCOPES.youtube, refreshFailed: false }],
  streamplace: [{ accountId: "did:plc:casey", scope: "atproto transition:generic", refreshFailed: false }],
};
const READS: [string, Reply][] = [
  ["GET https://api.twitch.tv/helix/channels", json(200, { data: [{ title: "Old", game_id: "509658", game_name: "Just Chatting", tags: ["English"] }] })],
  ["GET https://api.kick.com/public/v1/channels", json(200, { data: [{ broadcaster_user_id: 7, stream_title: "Old", category: { id: 15, name: "Just Chatting" }, stream: { is_live: false } }] })],
  ["GET https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet%2Cstatus%2CcontentDetails&broadcastStatus=active", json(200, { items: [] })],
  ["GET https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet%2Cstatus%2CcontentDetails&broadcastStatus=upcoming", json(200, { items: [
    { id: "late", snippet: { title: "Later", description: "", scheduledStartTime: "2026-11-12T02:00:00Z" } },
    { id: "bc1", snippet: { title: "Old", description: "Words", scheduledStartTime: "2026-11-10T02:00:00Z" } },
  ] })],
];
const form = (over: Partial<StreamInfoForm> = {}): StreamInfoForm => ({ title: "", category: "", tags: [], description: "", scheduledStart: null, ...over });
const ctx = { now: NOW, resolved: {}, youtubeSpentUntil: null, thumbnail: null };

test("the reads: what each platform has now, the next scheduled YouTube stream, 2 YouTube units", async () => {
  const t = scripted(READS);
  const { d } = deps(t);
  const { reads, youtubeUnits } = await readPlatforms(d, channels, links);
  assert.deepEqual(reads.map((r) => [r.key, r.status]), [["twitch", "ready"], ["youtube", "ready"], ["kick", "ready"], ["streamplace", "ready"]]);
  assert.deepEqual(reads[0], { key: "twitch", label: "Twitch", status: "ready", accountId: "100", now: { platform: "twitch", title: "Old", categoryId: "509658", categoryName: "Just Chatting", tags: ["English"] } });
  assert.deepEqual(reads[1], { key: "youtube", label: "YouTube", status: "ready", accountId: "UC1", now: { platform: "youtube",
    broadcast: { id: "bc1", live: false, title: "Old", description: "Words", scheduledStartTime: "2026-11-10T02:00:00Z", scheduledEndTime: null } } });
  assert.deepEqual(reads[2], { key: "kick", label: "Kick", status: "ready", accountId: "7", slug: "casey", now: { platform: "kick", title: "Old", categoryId: 15, categoryName: "Just Chatting", tags: null } });
  assert.equal(youtubeUnits, 2);
  // Twitch is read with the streamer's own token; Kick's channel read with the APP token (a user token
  // needs channel:read, which Kick never grants back); YouTube with the streamer's token.
  assert.equal(t.calls[0]!.headers.authorization, "Bearer user-twitch-100");
  assert.equal(t.calls[0]!.headers["client-id"], "cid");
  assert.equal(t.calls.find((c) => c.url.includes("kick.com"))!.headers.authorization, "Bearer app-kick");
  assert.ok(t.calls.every((c) => c.method === "GET"), "a read writes nothing");
});

test("the scope-missing state: the platform asks for nothing and the card says reconnect", async () => {
  const t = scripted(READS);
  const { d } = deps(t);
  const { reads } = await readPlatforms(d, channels, { ...links, twitch: [{ accountId: "100", scope: "chat:read", refreshFailed: false }] });
  assert.equal(reads[0]!.status, "reconnect");
  assert.ok(!t.calls.some((c) => c.url.includes("twitch.tv")), "no Twitch call for a link that cannot write");
});

test("an unconnected platform does not show; a linked account that is not the channel is said", async () => {
  const t = scripted(READS);
  const { d } = deps(t);
  const { reads } = await readPlatforms(d, { ...channels, twitchId: null, youtubeChannelId: null, streamplaceDid: null }, { ...links, kick: [{ ...links.kick![0]!, accountId: "8" }] });
  assert.deepEqual(reads.map((r) => r.key), ["kick"]);
  assert.equal(reads[0]!.status, "link");
  assert.equal((reads[0] as { why: string }).why, "The linked Kick account isn't this site's Kick channel.");
});

test("a live YouTube stream is the one edited; a read on a spent day is said and latched", async () => {
  const live = scripted([["GET https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { items: [{ id: "on", snippet: { title: "Now", scheduledStartTime: "2026-11-09T19:00:00Z" } }] })]]);
  const a = deps(live);
  const r1 = await readPlatforms(a.d, { ...channels, twitchId: null, kickSlug: null, streamplaceDid: null }, links);
  assert.deepEqual((r1.reads[0] as { now: { broadcast: { id: string; live: boolean } } }).now.broadcast.live, true);
  assert.equal(r1.youtubeUnits, 1, "active found: the upcoming list is not asked");

  const spent = scripted([["GET https://www.googleapis.com/youtube/v3/liveBroadcasts", json(403, { error: { errors: [{ domain: "youtube.quota", reason: "quotaExceeded" }], message: "quota" } })]]);
  const b = deps(spent);
  const r2 = await readPlatforms(b.d, { ...channels, twitchId: null, kickSlug: null, streamplaceDid: null }, links);
  assert.equal(r2.reads[0]!.status, "unreadable");
  assert.equal(b.quota.noted, 1);
});

test("category look-ups go by the platform's own list, exact name first", async () => {
  const t = scripted([
    ["GET https://api.twitch.tv/helix/search/categories", json(200, { data: [{ id: "1", name: "Politics and Debate" }, { id: "515214", name: "Politics" }] })],
    ["GET https://api.kick.com/public/v2/categories", json(200, { data: [] })],
    ["GET https://api.kick.com/public/v1/categories", json(200, { data: [{ id: 9, name: "Political" }] })],
  ]);
  const { d } = deps(t);
  const { reads } = await readPlatforms(deps(scripted(READS)).d, channels, links);
  const hits = await resolveCategories(d, form({ category: "politics" }), reads);
  assert.deepEqual(hits, { twitch: { id: "515214", name: "Politics" }, kick: { id: null, near: ["Political"] } });
  assert.equal(new URL(t.calls[0]!.url).searchParams.get("query"), "politics");
  assert.equal(t.calls[0]!.headers.authorization, "Bearer app-twitch");
  // The same name as now asks nobody.
  const t2 = scripted([]);
  assert.deepEqual(await resolveCategories(deps(t2).d, form({ category: "Just Chatting" }), reads), {});
  assert.equal(t2.calls.length, 0);
});

async function planned(f: StreamInfoForm, thumbnail: { type: string; size: number } | null = null): Promise<PlatformPlan[]> {
  const { reads } = await readPlatforms(deps(scripted(READS)).d, channels, links);
  return planAll(reads, f, { ...ctx, thumbnail, resolved: { twitch: { id: "515214", name: "Politics" }, kick: { id: "21", name: "Politics" } } });
}
const WRITES_OK: [string, Reply][] = [
  ["PATCH https://api.twitch.tv/helix/channels", json(204)],
  ["PATCH https://api.kick.com/public/v1/channels", json(204)],
  ["PUT https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { id: "bc1" })],
  ["POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set", json(200, { items: [] })],
];
const ALL = ["twitch", "youtube", "kick", "streamplace"];
const png = { type: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) };

test("the requests on the wire: each platform's own method, address, token and body", async () => {
  const plans = await planned(form({ title: "New", category: "Politics", tags: ["News"], description: "More" }), { type: "image/png", size: 4 });
  const t = scripted(WRITES_OK);
  const { d, sp } = deps(t);
  const results = await sendPlans(d, channels, plans, ALL, png);
  assert.deepEqual(results.map((r) => [r.key, r.outcome]), [["twitch", "sent"], ["youtube", "sent"], ["kick", "sent"], ["streamplace", "sent"]]);
  const tw = t.calls.find((c) => c.url.includes("twitch.tv"))!;
  assert.equal(tw.url, "https://api.twitch.tv/helix/channels?broadcaster_id=100");
  assert.deepEqual([tw.headers.authorization, tw.headers["client-id"], tw.headers["content-type"]], ["Bearer user-twitch-100", "cid", "application/json"]);
  assert.deepEqual(tw.body, { title: "New", game_id: "515214", tags: ["News"] });
  const kk = t.calls.find((c) => c.url.includes("kick.com"))!;
  assert.equal(kk.headers.authorization, "Bearer user-kick-7", "Kick is written with the streamer's own token, for the channel's own account");
  assert.deepEqual(kk.body, { stream_title: "New", category_id: 21, custom_tags: ["News"] });
  const yt = t.calls.find((c) => c.method === "PUT")!;
  assert.equal(yt.url, "https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet");
  assert.deepEqual(yt.body, { id: "bc1", snippet: { title: "New", description: "More", scheduledStartTime: "2026-11-10T02:00:00Z" } });
  const th = t.calls.find((c) => c.url.includes("thumbnails"))!;
  assert.equal(th.url, "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=bc1&uploadType=media");
  assert.equal(th.headers["content-type"], "image/png");
  assert.deepEqual([...(th.body as Uint8Array)], [137, 80, 78, 71]);
  assert.deepEqual(sp.puts, [{ rkey: "3abc", swap: "cid1", record: { ...spValue, title: "New", tags: ["News"] } }]);
});

test("one platform refusing never blocks the others, and its own words reach the card", async () => {
  const plans = await planned(form({ title: "New" }));
  const t = scripted([
    ["PATCH https://api.twitch.tv/helix/channels", () => { throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") }); }],
    ["PATCH https://api.kick.com/public/v1/channels", json(400, { message: "Stream title contains banned words" })],
    ["PUT https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { id: "bc1" })],
  ]);
  const { d } = deps(t, { repo: async () => repo({ put: async () => { throw Object.assign(new Error("Could not find record"), { status: 400, error: "InvalidSwap" }); } }).r });
  const results = await sendPlans(d, channels, plans, ALL, null);
  assert.deepEqual(results, [
    { key: "twitch", label: "Twitch", outcome: "failed", words: "Twitch could not be reached — try again in a minute." },
    { key: "youtube", label: "YouTube", outcome: "sent", words: "Sent." },
    { key: "kick", label: "Kick", outcome: "refused", words: "Stream title contains banned words" },
    { key: "streamplace", label: "Streamplace", outcome: "refused", words: "Could not find record" },
  ]);
});

test("a refused sign-in reads as reconnect, never a silent failure", async () => {
  const plans = await planned(form({ title: "New" }));
  const t = scripted([["PATCH https://api.twitch.tv/helix/channels", json(401, { message: "Missing scope: channel:manage:broadcast" })]]);
  const [r] = await sendPlans(deps(t).d, channels, plans, ["twitch"], null);
  assert.deepEqual(r, { key: "twitch", label: "Twitch", outcome: "reconnect", words: "Needs reconnecting: Twitch refused the saved sign-in." });
});

test("the tick-off: an unticked platform is not written to at all", async () => {
  const plans = await planned(form({ title: "New" }));
  const t = scripted(WRITES_OK);
  const { d, sp } = deps(t);
  const results = await sendPlans(d, channels, plans, ["youtube"], null);
  assert.deepEqual(results.map((r) => r.key), ["youtube"]);
  assert.deepEqual(t.calls.map((c) => c.method + " " + c.url.split("?")[0]), ["PUT https://www.googleapis.com/youtube/v3/liveBroadcasts"]);
  assert.equal(sp.puts.length, 0);
  assert.deepEqual(await sendPlans(d, channels, plans, [], null), [], "nothing ticked writes nothing");
});

test("YouTube's spent day on a send: latched, the thumbnail's 50 units are not spent on top", async () => {
  const plans = await planned(form({ title: "New" }), { type: "image/png", size: 4 });
  const t = scripted([["PUT https://www.googleapis.com/youtube/v3/liveBroadcasts", json(403, { error: { errors: [{ domain: "youtube.quota", reason: "quotaExceeded" }], message: "The request cannot be completed because you have exceeded your quota." } })]]);
  const { d, quota } = deps(t);
  const [r] = await sendPlans(d, channels, plans, ["youtube"], png);
  assert.deepEqual(r, { key: "youtube", label: "YouTube", outcome: "failed", words: "YouTube's daily allowance is used up — nothing more goes to YouTube until midnight Pacific time." });
  assert.equal(quota.noted, 1);
  assert.ok(!t.calls.some((c) => c.url.includes("thumbnails")));
});

test("the title went in but the thumbnail was refused: partly, in YouTube's own words", async () => {
  const plans = await planned(form({ title: "New" }), { type: "image/png", size: 4 });
  const t = scripted([
    ["PUT https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { id: "bc1" })],
    ["POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set", json(403, { error: { errors: [{ reason: "forbidden" }], message: "The authenticated user doesn't have permissions to upload and set custom video thumbnails." } })],
  ]);
  const [r] = await sendPlans(deps(t).d, channels, plans, ["youtube"], png);
  assert.equal(r!.outcome, "partly");
  // The platform's words as the chat's refusal rule tidies them (cut at 80 characters).
  assert.equal(r!.words, "The stream's details are sent. Thumbnail refused: The authenticated user doesn't have permissions to upload and set custom video …");
});

test("scheduling a new YouTube stream: the read finds the default stream key, the send creates the stream and attaches it", async () => {
  const none = scripted([
    ["GET https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { items: [] })],
    ["GET https://www.googleapis.com/youtube/v3/liveStreams", json(200, { items: [{ id: "s-other", snippet: { title: "Other", isDefaultStream: false } }, { id: "s-def", snippet: { title: "Main", isDefaultStream: true } }] })],
  ]);
  const { reads } = await readPlatforms(deps(none).d, { ...channels, twitchId: null, kickSlug: null, streamplaceDid: null }, links);
  const plans = planAll(reads, form({ title: "Sunday", scheduledStart: "2026-11-15T03:00:00.000Z" }), ctx);
  const t = scripted([
    ["POST https://www.googleapis.com/youtube/v3/liveBroadcasts/bind", json(200, { id: "new1" })],
    ["POST https://www.googleapis.com/youtube/v3/liveBroadcasts", json(200, { id: "new1" })],
  ]);
  const [r] = await sendPlans(deps(t).d, channels, plans, ["youtube"], null);
  assert.deepEqual(r, { key: "youtube", label: "YouTube", outcome: "sent", words: "Scheduled. Find it in YouTube Studio › Content › Live." });
  assert.equal(t.calls.length, 2, "the key was found by the read; the send only creates and attaches");
  const ins = t.calls[0]!;
  assert.equal(ins.url, "https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet%2Cstatus%2CcontentDetails");
  assert.deepEqual(ins.body, { snippet: { title: "Sunday", scheduledStartTime: "2026-11-15T03:00:00.000Z" },
    status: { privacyStatus: "public" }, contentDetails: { enableAutoStart: true, enableAutoStop: true } });
  assert.equal(t.calls[1]!.url, "https://www.googleapis.com/youtube/v3/liveBroadcasts/bind?id=new1&part=id&streamId=s-def");
});

test("two linked accounts for one platform, either order: the check and the write both use the configured channel's", async () => {
  const otherKick = { accountId: "999", scope: `user:read ${OWNER_WRITE_SCOPES.kick}`, refreshFailed: false };
  const otherYt = { accountId: "UC-other", scope: OWNER_WRITE_SCOPES.youtube, refreshFailed: false };
  for (const flip of [false, true]) {
    const two: InfoLinks = { ...links,
      kick: flip ? [links.kick![0]!, otherKick] : [otherKick, links.kick![0]!],
      youtube: flip ? [links.youtube![0]!, otherYt] : [otherYt, links.youtube![0]!] };
    const r = scripted(READS);
    const { reads } = await readPlatforms(deps(r).d, channels, two);
    assert.equal(r.calls.find((c) => c.url.includes("googleapis"))!.headers.authorization, "Bearer user-youtube-UC1", "YouTube is read as the channel's account");
    const plans = planAll(reads, form({ title: "New" }), ctx);
    const t = scripted(WRITES_OK);
    await sendPlans(deps(t).d, channels, plans, ALL, null);
    assert.equal(t.calls.find((c) => c.url.includes("kick.com"))!.headers.authorization, "Bearer user-kick-7");
    assert.equal(t.calls.find((c) => c.method === "PUT")!.headers.authorization, "Bearer user-youtube-UC1");
  }
});

test("only another account linked: nothing is read or written as it, and the card says which", async () => {
  const only: InfoLinks = { ...links,
    kick: [{ accountId: "999", scope: `user:read ${OWNER_WRITE_SCOPES.kick}`, refreshFailed: false }],
    youtube: [{ accountId: "UC-other", scope: OWNER_WRITE_SCOPES.youtube, refreshFailed: false }] };
  const r = scripted(READS);
  const { reads } = await readPlatforms(deps(r).d, channels, only);
  const kick = reads.find((x) => x.key === "kick")!;
  const yt = reads.find((x) => x.key === "youtube")!;
  assert.equal(kick.status, "link");
  assert.equal(yt.status, "link");
  assert.ok(!r.calls.some((c) => c.url.includes("googleapis")), "no YouTube call as the other account");
  const t = scripted(WRITES_OK);
  const results = await sendPlans(deps(t).d, channels, planAll(reads, form({ title: "New" }), ctx), ["kick", "youtube"], null);
  assert.deepEqual(results, []);
  assert.equal(t.calls.length, 0);
});

test("the send re-checks the pinned account against the channel configured NOW, and asks for that account's token", async () => {
  const plans = await planned(form({ title: "New" }));
  const t = scripted(WRITES_OK);
  const asked: string[] = [];
  const { d } = deps(t, { userToken: async (p, account) => { asked.push(`${p}:${account}`); return `user-${p}-${account}`; } });
  const results = await sendPlans(d, { ...channels, youtubeChannelId: "UC-changed" }, plans, ["kick", "youtube"], null);
  assert.deepEqual(results.map((r) => [r.key, r.outcome]), [["youtube", "reconnect"], ["kick", "sent"]]);
  assert.match(results[0]!.words, /isn't this site's YouTube channel/);
  assert.ok(!t.calls.some((c) => c.method === "PUT"), "nothing written to a channel that is no longer the configured one");
  assert.deepEqual(asked, ["kick:7"]);
});

test("Kick: a slug changed after the card read it sends nothing to the channel it read; the same slug in other letters still sends", async () => {
  const plans = await planned(form({ title: "New" }));
  const t = scripted(WRITES_OK);
  const [moved] = await sendPlans(deps(t).d, { ...channels, kickSlug: "someone-else" }, plans, ["kick"], null);
  assert.equal(moved!.outcome, "failed");
  assert.match(moved!.words, /Kick channel changed after the card read it\. Refresh/);
  assert.equal(t.calls.length, 0, "no PATCH to the channel the card read before the change");
  const [none] = await sendPlans(deps(t).d, { ...channels, kickSlug: null }, plans, ["kick"], null);
  assert.equal(none!.outcome, "failed", "Kick no longer set up: nothing sent");
  assert.equal(t.calls.length, 0);
  const [same] = await sendPlans(deps(t).d, { ...channels, kickSlug: "Casey" }, plans, ["kick"], null);
  assert.equal(same!.outcome, "sent");
  assert.equal(t.calls.length, 1);
});

test("RETRY: a send that failed is sent again on the next press, and nothing is remembered as sent", async () => {
  const plans = await planned(form({ title: "New" }));
  let kickUp = false;
  const t = scripted([["PATCH https://api.kick.com/public/v1/channels", { get status() { return kickUp ? 204 : 503; }, body: {} } as Reply]]);
  const { d } = deps(t);
  const first = await sendPlans(d, channels, plans, ["kick"], null);
  assert.equal(first[0]!.outcome, "failed");
  kickUp = true;
  const again = await sendPlans(d, channels, plans, ["kick"], null);
  assert.equal(again[0]!.outcome, "sent");
  assert.equal(t.calls.length, 2, "one call per press, no hidden retries burning a platform's limit");
});

test("RESTART: the spent-day latch lives in the process; a fresh one starts clear and re-latches on YouTube's word", () => {
  let now = NOW;
  const before = createQuotaLatch(() => now);
  before.note();
  assert.equal(before.spentUntil(), Date.parse("2026-11-10T08:00:00Z"));
  const after = createQuotaLatch(() => now); // a restarted web process
  assert.equal(after.spentUntil(), null, "a restart forgets — YouTube says it again on the first call, and that latches");
  now = Date.parse("2026-11-10T08:00:01Z");
  assert.equal(before.spentUntil(), null, "midnight Pacific clears it by itself");
});
