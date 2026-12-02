// Task 55 (k, 2026-11-10): the Stream info card edited a 2024 leftover as "the next scheduled
// stream", then picked a private one with no start time and YouTube refused the start time.
// Run against a SCRIPTED transport (no call leaves the process), with the shapes YouTube returned
// for k's channel: A — created, unlisted, a start time long past, no stream key; B — ready,
// private, NO start time, bound to a key; two stream keys, neither flagged default.
// Run: node --test app/lib/streamInfoYoutubeTarget.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readPlatforms, sendPlans, type InfoDeps, type InfoChannels } from "./streamInfoPlatforms.ts";
import { planAll, OWNER_WRITE_SCOPES, YT_UPCOMING_GRACE_MS, type InfoLinks, type InfoRead, type PlatformNow, type PlatformPlan, type StreamInfoForm, type YtBroadcast } from "./streamInfo.ts";

const NOW = Date.parse("2026-11-11T03:00:00Z");
const YT = "https://www.googleapis.com/youtube/v3";
type Call = { method: string; url: string; body: unknown };
type Reply = { status: number; body?: unknown };
const json = (status: number, body?: unknown): Reply => ({ status, body });

function scripted(script: [string, Reply | (() => Reply)][]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = init?.body;
    calls.push({ method, url, body: typeof raw === "string" && raw ? JSON.parse(raw) : null });
    const hit = script.find(([k]) => { const [m, p] = k.split(" "); return m === method && url.startsWith(p!); });
    if (!hit) throw new Error(`unscripted ${method} ${url}`);
    const r = typeof hit[1] === "function" ? hit[1]() : hit[1];
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls };
}
const deps = (t: ReturnType<typeof scripted>): InfoDeps => ({
  fetch: t.fetch, now: () => NOW,
  userToken: async (p, a) => `user-${p}-${a}`, appToken: async (p) => `app-${p}`, twitchClientId: "cid",
  repo: async () => null, noteYoutubeQuota: () => {},
});
const channels: InfoChannels = { twitchId: null, kickSlug: null, youtubeChannelId: "UC1", streamplaceDid: null };
const links: InfoLinks = { youtube: [{ accountId: "UC1", scope: OWNER_WRITE_SCOPES.youtube, refreshFailed: false }] };
const form = (over: Partial<StreamInfoForm> = {}): StreamInfoForm => ({ title: "", category: "", tags: [], description: "", scheduledStart: null, ...over });
const ctx = { now: NOW, resolved: {}, youtubeSpentUntil: null, thumbnail: null };

// ── k's channel, as YouTube returned it ──
const A = { id: "A", snippet: { title: "Leftover 2024", description: "", publishedAt: "2024-10-03T18:00:00Z", scheduledStartTime: "2024-10-03T20:00:00Z" },
  status: { lifeCycleStatus: "created", privacyStatus: "unlisted" }, contentDetails: { enableAutoStart: false } };
const B = { id: "B", snippet: { title: "Vertical test", description: "", publishedAt: "2026-07-14T18:00:00Z" },
  status: { lifeCycleStatus: "ready", privacyStatus: "private" }, contentDetails: { boundStreamId: "s-vert", enableAutoStart: false } };
const future = { id: "F", snippet: { title: "Tomorrow", description: "", publishedAt: "2026-11-10T18:00:00Z", scheduledStartTime: "2026-11-12T03:00:00Z" },
  status: { lifeCycleStatus: "ready", privacyStatus: "public" }, contentDetails: { boundStreamId: "s-def" } };
const passed20 = { id: "P", snippet: { title: "Tonight", description: "", publishedAt: "2026-11-10T18:00:00Z", scheduledStartTime: new Date(NOW - 20 * 60_000).toISOString() },
  status: { lifeCycleStatus: "ready", privacyStatus: "public" }, contentDetails: { boundStreamId: "s-def" } };
const live = { id: "L", snippet: { title: "On now", description: "", publishedAt: "2026-11-10T18:00:00Z", scheduledStartTime: "2026-11-11T02:00:00Z", actualStartTime: "2026-11-11T02:05:00Z" },
  status: { lifeCycleStatus: "live", privacyStatus: "public" }, contentDetails: { boundStreamId: "s-def" } };
const KEYS = { items: [{ id: "s-vert", snippet: { title: "Vertical", isDefaultStream: false } }, { id: "s-def", snippet: { title: "Default stream key", isDefaultStream: false } }] };
const DONE = { items: [
  { id: "old", snippet: { title: "Old", actualStartTime: "2026-10-01T02:00:00Z", actualEndTime: "2026-10-01T05:00:00Z" }, contentDetails: { boundStreamId: "s-vert" } },
  { id: "last", snippet: { title: "Last", actualStartTime: "2026-11-09T03:40:00Z", actualEndTime: "2026-11-09T09:45:00Z" }, contentDetails: { boundStreamId: "s-def" } },
] };

function channel(upcoming: unknown[], { active = [] as unknown[], keys = KEYS as unknown, done = DONE as unknown } = {}) {
  return scripted([
    [`GET ${YT}/liveBroadcasts?part=snippet%2Cstatus%2CcontentDetails&broadcastStatus=active`, json(200, { items: active })],
    [`GET ${YT}/liveBroadcasts?part=snippet%2Cstatus%2CcontentDetails&broadcastStatus=upcoming`, json(200, { items: upcoming })],
    [`GET ${YT}/liveBroadcasts?part=snippet%2CcontentDetails&broadcastStatus=completed`, json(200, done)],
    [`GET ${YT}/liveStreams`, json(200, keys)],
    [`POST ${YT}/liveBroadcasts/bind`, json(200, { id: "new1" })],
    [`POST ${YT}/liveBroadcasts`, json(200, { id: "new1" })],
    [`PUT ${YT}/liveBroadcasts`, json(200, { id: "x" })],
  ]);
}
async function read(t: ReturnType<typeof scripted>) {
  const { reads, youtubeUnits } = await readPlatforms(deps(t), channels, links);
  const r = reads[0] as Extract<InfoRead, { status: "ready" }>;
  assert.equal(r.status, "ready");
  const now = r.now as Extract<PlatformNow, { platform: "youtube" }>;
  return { reads, units: youtubeUnits, broadcast: now.broadcast as YtBroadcast | null, now };
}

test("A only, B only, A+B in both orders: no stream counts as the next scheduled one", async () => {
  for (const list of [[A], [B], [A, B], [B, A]]) {
    const { broadcast } = await read(channel(list));
    assert.equal(broadcast, null, `upcoming ${list.map((x) => x.id).join("+")}: a leftover is never the target`);
  }
});

test("a future stream beside leftover A is the one found, and one whose start passed 20 minutes ago still counts", async () => {
  assert.equal((await read(channel([A, future]))).broadcast?.id, "F");
  assert.equal((await read(channel([future, A, B]))).broadcast?.id, "F");
  const late = await read(channel([A, B, passed20, future]));
  assert.equal(late.broadcast?.id, "P", "scheduled for 7:00, edited at 7:20 before going live: still found");
  // The grace is a fixed window, and A sits years outside it.
  assert.ok(YT_UPCOMING_GRACE_MS >= 60 * 60_000 && YT_UPCOMING_GRACE_MS <= 6 * 60 * 60_000);
  const gone = { ...passed20, snippet: { ...passed20.snippet, scheduledStartTime: new Date(NOW - YT_UPCOMING_GRACE_MS - 60_000).toISOString() } };
  assert.equal((await read(channel([gone]))).broadcast, null, "past the grace: a leftover");
});

test("live beside the leftovers: the live stream wins and the upcoming list is not read", async () => {
  const t = channel([A, B], { active: [live] });
  const { broadcast, units } = await read(t);
  assert.equal(broadcast?.id, "L");
  assert.equal(broadcast?.live, true);
  assert.equal(units, 1);
  assert.ok(!t.calls.some((c) => c.url.includes("upcoming") || c.url.includes("liveStreams")));
});

test("no publishedAt stand-in: B (no start time) is not the target even alone", async () => {
  const { broadcast } = await read(channel([B]));
  assert.equal(broadcast, null);
});

test("nothing to edit, no start time: the line says so plainly and nothing is sent to a leftover", async () => {
  const { reads } = await read(channel([A, B]));
  const [p] = planAll(reads, form({ title: "New title" }), ctx);
  assert.equal(p!.request, null);
  assert.equal(p!.blocked, "YouTube has no scheduled stream to edit. Give a start time and the card makes a new one.");
});

test("two keys and no default flag: the new stream takes the key the last finished stream used, named before Send; 4 units to read, 2 to send", async () => {
  const t = channel([A, B]);
  const { reads, units, now } = await read(t);
  assert.equal(units, 4, "active + upcoming + stream keys + finished streams");
  assert.deepEqual(now.newKey, { streamId: "s-def", name: "Default stream key", why: "last" });
  const [p] = planAll(reads, form({ title: "Sunday", scheduledStart: "2026-11-15T03:00:00.000Z" }), ctx);
  assert.equal(p!.target, "a new scheduled stream (Public)");
  assert.ok(p!.notes.includes("It goes on the stream key “Default stream key” — the one your last finished stream used."), p!.notes.join(" | "));
  assert.equal(p!.units, 2, "create + attach");
  const s = channel([]);
  const [r] = await sendPlans(deps(s), channels, [p!], ["youtube"], null);
  assert.deepEqual(r, { key: "youtube", label: "YouTube", outcome: "sent", words: "Scheduled. Find it in YouTube Studio › Content › Live." });
  assert.deepEqual(s.calls.map((c) => c.method + " " + c.url.split("?")[0]), [`POST ${YT}/liveBroadcasts`, `POST ${YT}/liveBroadcasts/bind`]);
  assert.equal(s.calls[1]!.url, `${YT}/liveBroadcasts/bind?id=new1&part=id&streamId=s-def`);
  assert.ok(!s.calls.some((c) => c.url.includes("/A") || c.url.includes("id=A") || c.url.includes("id=B")), "the leftovers are not touched");
});

test("two keys, no default flag, no finished stream to go by: the check step names both keys BEFORE Send, and the result says pick one in Studio", async () => {
  const { reads, now } = await read(channel([A, B], { done: { items: [] } }));
  assert.deepEqual(now.newKey, { streamId: null, names: ["Vertical", "Default stream key"] });
  const [p] = planAll(reads, form({ title: "Sunday", scheduledStart: "2026-11-15T03:00:00.000Z" }), ctx);
  const warn = "This channel has 2 stream keys (Vertical, Default stream key) and none is marked default, so the new stream gets none. Pick one for it in YouTube Studio › Content › Live before going live.";
  assert.ok(p!.notes.includes(warn), p!.notes.join(" | "));
  assert.equal(p!.units, 1, "create only");
  const s = channel([]);
  const [r] = await sendPlans(deps(s), channels, [p!], ["youtube"], null);
  assert.equal(r!.outcome, "partly");
  assert.equal(r!.words, "Scheduled. Find it in YouTube Studio › Content › Live. It has no stream key yet — this channel has 2 (Vertical, Default stream key): pick one there before going live.");
  assert.ok(!s.calls.some((c) => c.url.includes("/bind")), "no guess at a key");
});

test("a sole key or a default-flagged key is used without looking at finished streams", async () => {
  const one = await read(channel([], { keys: { items: [KEYS.items[1]] } }));
  assert.deepEqual(one.now.newKey, { streamId: "s-def", name: "Default stream key", why: "only" });
  assert.equal(one.units, 3);
  const flagged = await read(channel([], { keys: { items: [KEYS.items[0], { id: "s-def", snippet: { title: "Default stream key", isDefaultStream: true } }] } }));
  assert.deepEqual(flagged.now.newKey, { streamId: "s-def", name: "Default stream key", why: "default" });
});

test("the check step names the stream it edits by title and start time, its visibility when not Public, and a missing stream key", async () => {
  const hidden = { ...future, status: { lifeCycleStatus: "created", privacyStatus: "unlisted" }, contentDetails: {} };
  const { reads } = await read(channel([A, hidden]));
  const [p] = planAll(reads, form({ title: "New title" }), ctx);
  assert.equal(p!.target, "the next scheduled stream");
  assert.equal(p!.targetAt, "2026-11-12T03:00:00Z");
  assert.equal(p!.targetDetail, "“Tomorrow” · Unlisted · no stream key attached");
  assert.ok(p!.notes.includes("It stays Unlisted — the card doesn't change who can see it. Change that in YouTube Studio."));
  assert.ok(p!.notes.includes("It has no stream key attached — pick one in YouTube Studio › Content › Live before going live."));
  // The update writes the snippet only, never the visibility.
  assert.equal((p!.request as { mode: string }).mode, "update");
  const s = channel([]);
  await sendPlans(deps(s), channels, [p!], ["youtube"], null);
  assert.equal(s.calls[0]!.url, `${YT}/liveBroadcasts?part=snippet`);
  assert.equal((s.calls[0]!.body as { status?: unknown }).status, undefined);
  const [pub] = planAll((await read(channel([future]))).reads, form({ title: "New title" }), ctx);
  assert.equal(pub!.targetDetail, "“Tomorrow”", "Public and attached: just the title");
});

test("RETRY: a create YouTube refused goes again on the next press, one create per press", async () => {
  const { reads } = await read(channel([A, B]));
  const [p] = planAll(reads, form({ title: "Sunday", scheduledStart: "2026-11-15T03:00:00.000Z" }), ctx);
  let up = false;
  const s = scripted([
    [`POST ${YT}/liveBroadcasts/bind`, json(200, {})],
    [`POST ${YT}/liveBroadcasts`, () => (up ? json(200, { id: "new1" }) : json(503, { error: { errors: [{ reason: "backendError" }], message: "x" } }))],
  ]);
  const first = await sendPlans(deps(s), channels, [p!], ["youtube"], null);
  assert.equal(first[0]!.outcome, "failed");
  up = true;
  const again = await sendPlans(deps(s), channels, [p!], ["youtube"], null);
  assert.equal(again[0]!.outcome, "sent");
  assert.equal(s.calls.filter((c) => c.method === "POST" && !c.url.includes("bind")).length, 2);
});

test("RESTART: a fresh read after the new stream exists finds IT, so the next Send edits it — no second new stream, no leftover", async () => {
  const made = { id: "new1", snippet: { title: "Sunday", description: "", publishedAt: "2026-11-11T02:59:00Z", scheduledStartTime: "2026-11-15T03:00:00Z" },
    status: { lifeCycleStatus: "ready", privacyStatus: "public" }, contentDetails: { boundStreamId: "s-def" } };
  const { reads, broadcast } = await read(channel([B, A, made]));
  assert.equal(broadcast?.id, "new1");
  const [p] = planAll(reads, form({ title: "Sunday v2", scheduledStart: "2026-11-15T04:00:00.000Z" }), ctx);
  assert.deepEqual([(p!.request as { mode: string }).mode, (p!.request as { broadcastId: string }).broadcastId], ["update", "new1"]);
});

test("a YouTube answer past the size cap is not read: the card says it could not read, never “nothing scheduled”", async () => {
  const huge = { items: [{ ...future, snippet: { ...future.snippet, description: "x".repeat(3 * 1024 * 1024) } }] };
  const t = scripted([[`GET ${YT}/liveBroadcasts`, json(200, huge)]]);
  const { reads } = await readPlatforms(deps(t), channels, links);
  assert.equal(reads[0]!.status, "unreadable", "never taken as nothing scheduled, which would offer a duplicate");
  assert.equal((reads[0] as { why: string }).why, "YouTube's answer could not be read — Refresh to try again.");
});

// Vacuity anchor: the fixtures above are k's channel's real shapes; if they lose the leftovers'
// defining fields the tests above stop testing the bug.
test("anchor: leftover A has a long-past start, B has none", () => {
  assert.ok(Date.parse(A.snippet.scheduledStartTime) < NOW - 365 * 86_400_000);
  assert.equal("scheduledStartTime" in B.snippet, false);
  const _p: PlatformPlan | null = null; void _p;
});
