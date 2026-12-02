// The Stream info card's core, run (ROADMAP 28, #248 + #132): one form shaped into each
// platform's own request, the old → new diff, what each platform cannot take, the YouTube cost
// line and the day's budget, the permission states. Pure: no network, no clock of its own.
// Run: node --test app/lib/streamInfo.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planAll, parseTags, parseInfoForm, youtubeCost, youtubeCostWords, nextPacificMidnight, linkGate,
  OWNER_WRITE_SCOPES, YT_UNITS, type InfoRead, type StreamInfoForm, type PlanContext,
} from "./streamInfo.ts";

const NOW = Date.parse("2026-11-09T20:00:00Z");
const form = (over: Partial<StreamInfoForm> = {}): StreamInfoForm =>
  ({ title: "", category: "", tags: [], description: "", scheduledStart: null, ...over });
const ctx = (over: Partial<PlanContext> = {}): PlanContext =>
  ({ now: NOW, resolved: {}, youtubeSpentUntil: null, thumbnail: null, ...over });

const twitch: InfoRead = { key: "twitch", label: "Twitch", status: "ready", accountId: "100",
  now: { platform: "twitch", title: "Old title", categoryId: "509658", categoryName: "Just Chatting", tags: ["English", "Politics"] } };
const kick: InfoRead = { key: "kick", label: "Kick", status: "ready", accountId: "7",
  now: { platform: "kick", title: "Old title", categoryId: 15, categoryName: "Just Chatting", tags: null } };
const upcoming = { id: "bc1", live: false, title: "Old title", description: "Old words", scheduledStartTime: "2026-11-10T02:00:00Z", scheduledEndTime: null };
const youtube = (b: typeof upcoming | null = upcoming): InfoRead => ({ key: "youtube", label: "YouTube", status: "ready", accountId: "UC1",
  now: { platform: "youtube", broadcast: b, ...(b ? {} : { newKey: { streamId: "s-def", name: "Default stream key", why: "only" as const } }) } });
const spValue = { $type: "place.stream.livestream", title: "Old title", createdAt: "2026-11-09T19:00:00Z", post: { uri: "at://x/app.bsky.feed.post/1", cid: "c" }, tags: ["politics"] };
const streamplace = (open = true): InfoRead => ({ key: "streamplace", label: "Streamplace", status: "ready", accountId: "did:plc:casey",
  now: { platform: "streamplace", record: open ? { rkey: "3abc", cid: "cid1", value: spValue } : null } });

test("one form becomes each platform's own request: Twitch, Kick, YouTube and Streamplace", () => {
  const f = form({ title: "New title", category: "Politics", tags: ["English", "News"], description: "New words", scheduledStart: "2026-11-10T03:00:00.000Z" });
  const c = ctx({ resolved: { twitch: { id: "515214", name: "Politics" }, kick: { id: "7", name: "Politics" } } });
  const [tw, yt, kk, sp] = planAll([twitch, youtube(), kick, streamplace()], f, c);
  assert.deepEqual(tw!.request, { platform: "twitch", body: { title: "New title", game_id: "515214", tags: ["English", "News"] } });
  assert.deepEqual(kk!.request, { platform: "kick", body: { stream_title: "New title", category_id: 7, custom_tags: ["English", "News"] } });
  assert.deepEqual(yt!.request, { platform: "youtube", mode: "update", broadcastId: "bc1", thumbnail: false,
    snippet: { title: "New title", description: "New words", scheduledStartTime: "2026-11-10T03:00:00.000Z" } });
  // Streamplace's record is overwritten whole: everything it had (the announcing post) is kept.
  assert.deepEqual(sp!.request, { platform: "streamplace", rkey: "3abc", cid: "cid1",
    record: { ...spValue, title: "New title", tags: ["English", "News"] } });
});

test("the diff is old → new per platform, and an unchanged field is not a change", () => {
  const f = form({ title: "Old title", category: "just chatting", tags: ["politics", "english"] });
  const [tw] = planAll([twitch], f, ctx({ resolved: { twitch: { id: "509658", name: "Just Chatting" } } }));
  assert.deepEqual(tw!.changes, [], "same title, same category, same tags in another order and case");
  assert.equal(tw!.request, null, "nothing to change sends nothing");
  const [tw2] = planAll([twitch], form({ title: "New title" }), ctx());
  assert.deepEqual(tw2!.changes, [{ field: "title", from: "Old title", to: "New title" }]);
});

test("an empty field is left as each platform has it, never cleared", () => {
  const [tw, yt] = planAll([twitch, youtube()], form({ title: "New title" }), ctx());
  assert.deepEqual(tw!.request, { platform: "twitch", body: { title: "New title" } });
  // YouTube's update overwrites the whole snippet: what the form leaves empty is sent back as it is.
  assert.deepEqual((yt!.request as { snippet: unknown }).snippet, { title: "New title", description: "Old words", scheduledStartTime: "2026-11-10T02:00:00Z" });
});

test("a field a platform cannot take is not sent there, and the card says so in a few words", () => {
  const f = form({ title: "New title", description: "Words", scheduledStart: "2026-11-10T03:00:00.000Z", category: "Politics", tags: ["News"] });
  const c = ctx({ resolved: { twitch: { id: "1", name: "Politics" }, kick: { id: "2", name: "Politics" } }, thumbnail: { type: "image/png", size: 1000 } });
  const [tw, yt, sp] = planAll([twitch, youtube(), streamplace()], f, c);
  assert.deepEqual(tw!.notes, ["Twitch doesn't take a description, a thumbnail or a start time here."]);
  assert.deepEqual(yt!.notes, ["YouTube doesn't take a category or tags here."]);
  assert.deepEqual(sp!.notes, ["Streamplace doesn't take a category, a description, a thumbnail or a start time here."]);
  assert.ok(!("description" in (tw!.request as { body: object }).body));
});

test("a category is sent by the platform's own id, and a name it does not know is said, not guessed", () => {
  const [tw, kk] = planAll([twitch, kick], form({ category: "Polticks" }), ctx({ resolved: { twitch: { id: null, near: ["Politics", "Poker"] }, kick: { id: null, near: [] } } }));
  assert.equal(tw!.request, null);
  assert.deepEqual(tw!.notes, ["Twitch has no category called “Polticks” — closest: Politics, Poker."]);
  assert.deepEqual(kk!.notes, ["Kick has no category called “Polticks”."]);
});

test("tags: Twitch takes letters and numbers up to 25, every platform at most 10; the rest are named", () => {
  const tags = parseTags("English, Sci-Fi, news  news, #Politics, averyveryverylongtagthatgoesonandon");
  assert.deepEqual(tags, ["English", "Sci-Fi", "news", "Politics", "averyveryverylongtagthatgoesonandon"], "comma or space separated, # dropped, no repeats");
  const [tw] = planAll([twitch], form({ tags }), ctx());
  assert.deepEqual((tw!.request as { body: { tags: string[] } }).body.tags, ["English", "news", "Politics"]);
  assert.deepEqual(tw!.notes, ["Twitch tags are letters and numbers only, up to 25 — left out: Sci-Fi, averyveryverylongtagthatgoesonandon."]);
  const many = Array.from({ length: 12 }, (_, i) => `t${i}`);
  const [kk] = planAll([kick], form({ tags: many }), ctx());
  assert.equal((kk!.request as { body: { custom_tags: string[] } }).body.custom_tags.length, 10);
  assert.deepEqual(kk!.notes, ["Kick takes 10 tags — left out: t10, t11."]);
  // Kick does not show its tags while offline: the diff says so rather than inventing "none".
  assert.equal(kk!.changes[0]!.from, "(Kick doesn't show them while offline)");
});

test("a title over a platform's limit is refused for that platform, never cut", () => {
  const long = "x".repeat(120);
  const [tw, yt] = planAll([twitch, youtube()], form({ title: long }), ctx());
  assert.equal((tw!.request as { body: { title: string } }).body.title, long, "Twitch takes 140");
  assert.equal(yt!.request, null);
  assert.deepEqual(yt!.notes, ["The title is longer than YouTube's 100 characters — not sent there."]);
});

test("YouTube: the next scheduled stream is edited; a live one keeps its start time; none and a start time schedules one", () => {
  const live = { ...upcoming, live: true, scheduledStartTime: "2026-11-09T19:00:00Z" };
  const [l] = planAll([youtube(live)], form({ title: "New", scheduledStart: "2026-11-10T03:00:00.000Z" }), ctx());
  assert.deepEqual((l!.request as { snippet: unknown }).snippet, { title: "New", description: "Old words", scheduledStartTime: "2026-11-09T19:00:00Z" });
  assert.deepEqual(l!.notes, ["YouTube is live — its start time stays."]);
  assert.equal(l!.target, "the live stream");

  const [none] = planAll([youtube(null)], form({ title: "New" }), ctx());
  assert.equal(none!.request, null);
  assert.equal(none!.blocked, "YouTube has no scheduled stream to edit. Give a start time and the card makes a new one.");

  const [made] = planAll([youtube(null)], form({ title: "New", description: "Words", scheduledStart: "2026-11-10T03:00:00.000Z" }), ctx());
  assert.deepEqual(made!.request, { platform: "youtube", mode: "insert", broadcastId: null, thumbnail: false, streamId: "s-def", keyWords: null,
    snippet: { title: "New", description: "Words", scheduledStartTime: "2026-11-10T03:00:00.000Z" } });
  assert.equal(made!.target, "a new scheduled stream (Public)");

  const [past] = planAll([youtube()], form({ scheduledStart: "2026-11-09T19:00:00.000Z" }), ctx());
  assert.equal(past!.request, null);
  assert.deepEqual(past!.notes, ["The start time has to be in the future."]);

  const [untitled] = planAll([youtube(null)], form({ scheduledStart: "2026-11-10T03:00:00.000Z" }), ctx());
  assert.equal(untitled!.blocked, "A new YouTube stream needs a title.");
});

test("YouTube's thumbnail: PNG or JPEG up to 2 MB, 50 units, and it rides on the stream it edits", () => {
  const [ok] = planAll([youtube()], form(), ctx({ thumbnail: { type: "image/jpeg", size: 500_000 } }));
  assert.deepEqual(ok!.request, { platform: "youtube", mode: "update", broadcastId: "bc1", snippet: null, thumbnail: true });
  assert.equal(ok!.units, YT_UNITS.thumbnail);
  assert.deepEqual(ok!.changes, [{ field: "thumbnail", from: "the current image", to: "the new image" }]);
  const [big] = planAll([youtube()], form(), ctx({ thumbnail: { type: "image/png", size: 3_000_000 } }));
  assert.equal(big!.request, null);
  assert.deepEqual(big!.notes, ["YouTube takes a PNG or JPEG thumbnail up to 2 MB — this one is not sent."]);
});

test("the cost: an edit 1 unit, a thumbnail 50, a new scheduled stream 2 (create, attach the key the read picked)", () => {
  const thumb = { type: "image/png", size: 10 };
  const [a] = planAll([youtube()], form({ title: "New" }), ctx());
  const [b] = planAll([youtube()], form({ title: "New" }), ctx({ thumbnail: thumb }));
  const [c] = planAll([youtube(null)], form({ title: "New", scheduledStart: "2026-11-10T03:00:00.000Z" }), ctx({ thumbnail: thumb }));
  assert.deepEqual([a!.units, b!.units, c!.units], [1, 51, 52]);
  assert.equal(youtubeCost([a!, b!], ["youtube"]), 1, "the first YouTube plan counts once per send");
  assert.equal(youtubeCost([b!], []), 0, "an unticked YouTube costs nothing");
});

test("the cost line says what this send costs against the day, in the words chat copies use", () => {
  // Task 105: a value and the one consequence (the same allowance copies site chat), no paragraph.
  assert.equal(youtubeCostWords(51, null, NOW), "51 of YouTube's 10,000 daily units · about 3 chat copies");
  assert.equal(youtubeCostWords(5, null, NOW), "5 of YouTube's 10,000 daily units · under 1 chat copy");
  assert.equal(youtubeCostWords(0, null, NOW), "No YouTube units");
  assert.match(youtubeCostWords(51, NOW + 3_600_000, NOW), /^YouTube's daily allowance is used up \(chat copies to YouTube stop too\)\. It comes back at midnight Pacific time\. Nothing goes to YouTube until then\.$/);
});

test("a spent day blocks YouTube alone; the other platforms still send", () => {
  const plans = planAll([twitch, youtube()], form({ title: "New" }), ctx({ youtubeSpentUntil: NOW + 60_000 }));
  assert.equal(plans[0]!.request !== null, true);
  assert.equal(plans[1]!.request, null);
  assert.match(plans[1]!.blocked ?? "", /^YouTube's daily allowance is used up/);
  // After the reset the block lifts by itself.
  const later = planAll([youtube()], form({ title: "New" }), ctx({ now: NOW + 120_000, youtubeSpentUntil: NOW + 60_000 }));
  assert.equal(later[0]!.blocked, null);
});

test("YouTube's day ends at midnight Pacific, across both clock changes", () => {
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-11-09T20:00:00Z"))).toISOString(), "2026-11-10T08:00:00.000Z", "PST");
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-07-01T12:00:00Z"))).toISOString(), "2026-07-02T07:00:00.000Z", "PDT");
  // 01:30 PDT on the night the clocks go back: the next midnight is already PST.
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-11-01T08:30:00Z"))).toISOString(), "2026-11-02T08:00:00.000Z");
  assert.equal(new Date(nextPacificMidnight(Date.parse("2026-03-08T09:30:00Z"))).toISOString(), "2026-03-09T07:00:00.000Z", "spring forward");
});

test("missing permission: the configured channel's stored link decides, and the card names the reconnect", () => {
  const link = (scope: string, over = {}) => ({ accountId: "42", scope, refreshFailed: false, ...over });
  const ok = (g: ReturnType<typeof linkGate>) => !("status" in g);
  assert.deepEqual(linkGate("twitch", "Twitch", [link("chat:read user:write:chat")], "42"),
    { key: "twitch", label: "Twitch", status: "reconnect", why: "Needs reconnecting to allow this: the linked Twitch account hasn't allowed changing the stream's info." });
  assert.ok(ok(linkGate("twitch", "Twitch", [link(`chat:read ${OWNER_WRITE_SCOPES.twitch}`)], "42")));
  assert.equal((linkGate("kick", "Kick", [link("user:read chat:write")], "42") as InfoRead).status, "reconnect");
  assert.ok(ok(linkGate("kick", "Kick", [link(`user:read ${OWNER_WRITE_SCOPES.kick}`)], "42")));
  assert.ok(ok(linkGate("youtube", "YouTube", [link(OWNER_WRITE_SCOPES.youtube)], "42")), "YouTube's one scope already allows it");
  assert.ok(ok(linkGate("streamplace", "Streamplace", [link("atproto transition:generic")], "42")));
  assert.equal((linkGate("twitch", "Twitch", [link(OWNER_WRITE_SCOPES.twitch, { refreshFailed: true })], "42") as InfoRead).status, "reconnect", "a dead link needs reconnecting too");
  assert.deepEqual(linkGate("twitch", "Twitch", [], "42"),
    { key: "twitch", label: "Twitch", status: "link", why: "The streamer's Twitch account isn't linked to the site." });
  assert.deepEqual(linkGate("twitch", "Twitch", [link(OWNER_WRITE_SCOPES.twitch)], "43"),
    { key: "twitch", label: "Twitch", status: "link", why: "The linked Twitch account isn't this site's Twitch channel." });
  // Two links for one platform: the configured channel's row is the one judged and returned, in either order.
  const mine = link(`x ${OWNER_WRITE_SCOPES.kick}`);
  const other = { accountId: "99", scope: "x", refreshFailed: true };
  assert.equal(linkGate("kick", "Kick", [other, mine], "42"), mine);
  assert.equal(linkGate("kick", "Kick", [mine, other], "42"), mine);
  // A not-ready platform plans nothing, and says why.
  const [p] = planAll([linkGate("twitch", "Twitch", [], "42") as InfoRead], form({ title: "New" }), ctx());
  assert.equal(p!.request, null);
  assert.equal(p!.blocked, "The streamer's Twitch account isn't linked to the site.");
});

test("Streamplace takes a title only while a stream is open there", () => {
  const [sp] = planAll([streamplace(false)], form({ title: "New" }), ctx());
  assert.equal(sp!.request, null);
  assert.equal(sp!.blocked, "No stream is open on Streamplace — it takes the title when you go live there.");
  const [bad] = planAll([streamplace()], form({ tags: ["lang:en", "two words"] }), ctx());
  assert.deepEqual((bad!.request as unknown as { record: { tags: string[] } }).record.tags, ["lang:en"]);
  assert.deepEqual(bad!.notes, ["Streamplace tags are letters, numbers and “:” only — left out: two words."]);
});

test("the route's form: the shape is checked, tags are cleaned, the start time is one ISO form", () => {
  assert.deepEqual(parseInfoForm({ title: "A", tags: ["#News", "news", "Politics"], scheduledStart: "2026-11-10T03:00:00Z" }),
    { title: "A", category: "", tags: ["News", "Politics"], description: "", scheduledStart: "2026-11-10T03:00:00.000Z" });
  for (const bad of [null, [], "x", { title: 5 }, { tags: "a" }, { tags: [1] }, { scheduledStart: "soon" }, { title: "x".repeat(1001) }]) {
    assert.equal(parseInfoForm(bad), null, JSON.stringify(bad));
  }
});

test("planAll keeps the reads' order, each platform planned on its own", () => {
  const f = form({ title: "New" });
  const all = planAll([kick, twitch], f, ctx());
  assert.deepEqual(all.map((p) => p.key), ["kick", "twitch"]);
  assert.deepEqual(all[1], planAll([twitch], f, ctx())[0]);
});
