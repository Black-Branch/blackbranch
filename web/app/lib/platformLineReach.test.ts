// Task 89 item 2: on 11-18 YouTube's broadcast ended (on purpose) 3 h 43 min before the rest of the
// stream; the site knew within a minute (the ingest's per-platform states read youtube=offline from
// 01:09 PT) yet kept offering YouTube in Send-to, and 292 lines were each sent to YouTube and
// refused `not_live` — each a wasted call, a ⊘ on the line and a "Posted here — YouTube isn't live."
// note at most every 3 minutes. The rule is "the platform cannot take a line right now", not "the
// stream is off": Twitch and Kick chat take lines while offline; YouTube has no live chat to post
// into once its broadcast is over (or before it starts). While a platform cannot take a line:
// Send-to shows it unavailable with the reason, the send leaves it out (no call, no note, no mark),
// it comes back by itself when the platform is live again, and the person's saved choice is never
// rewritten.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/platformLineReach.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountHook } from "./testDom.ts";
import { stripComments } from "./testSource.ts";
await import("./testTsx.ts");

const { publishPlatformStates, unavailablePlatforms, useUnavailablePlatforms, sendToStates, _resetLineReachForTests } = await import("./platformLineReach.ts");
const { lineUnavailableReason } = await import("./platformLineRule.ts");
const { resetRefusals, retryDestination } = await import("./platformRefusals.ts");
const { useSendChatMessage } = await import("./useSendChatMessage.ts");

const st = (state: string) => ({ state, since: 1 }) as never;
const realFetch = globalThis.fetch;
test.beforeEach(() => { resetRefusals(); _resetLineReachForTests(); });
test.afterEach(() => { globalThis.fetch = realFetch; });

test("which platform can take a line in which state — YouTube needs a live broadcast; Twitch, Kick and stream.place do not", () => {
  assert.equal(lineUnavailableReason("youtube", "offline"), "isn't live");
  assert.equal(lineUnavailableReason("youtube", "upcoming"), "isn't live yet", "a scheduled broadcast's chat refuses posts until it starts");
  assert.equal(lineUnavailableReason("youtube", "live"), null);
  assert.equal(lineUnavailableReason("youtube", "unknown"), null, "can't tell → keep offering it (the send itself still answers)");
  for (const p of ["twitch", "kick", "streamplace"]) {
    assert.equal(lineUnavailableReason(p, "offline"), null, `${p} takes a line while offline`);
  }
});

test("ACCEPTANCE (server): YouTube offline mid-session — the owner's fan-out leaves it out, then takes it back when live", () => {
  // The route's decision, with its own read of the owner's states (lineSkipsFor; wiring pinned below).
  const fan = (states: Record<string, unknown>) => ["twitch", "youtube", "kick"].filter((p) => !lineSkipsFor([p], states as never, false).has(p));
  assert.deepEqual(fan({ youtube: st("live") }), ["twitch", "youtube", "kick"]);
  assert.deepEqual(fan({ youtube: st("offline") }), ["twitch", "kick"]);
  assert.deepEqual(fan({ youtube: st("unknown") }), ["twitch", "youtube", "kick"], "can't tell → offered");
  assert.deepEqual(fan({ youtube: st("live") }), ["twitch", "youtube", "kick"], "back by itself");
});

test("the send carries no leave-out of the page's own — only the refusal store's skips; the saved choice is sent as it is", async () => {
  let body: { forced_destination?: string; skip_platforms?: string[] } = {};
  globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => { body = JSON.parse(init?.body ?? "{}"); return Response.json({ id: 1 }); }) as typeof fetch;
  publishPlatformStates({ youtube: st("offline") });
  await useSendChatMessage(() => {})("a", null, "youtube");
  assert.equal(body.forced_destination, "youtube");
  assert.equal(body.skip_platforms, undefined);
  retryDestination("youtube");
});

test("Send-to's states: the reason beside the name; a platform refusal (banned there…) outranks it", async () => {
  publishPlatformStates({ youtube: st("offline"), twitch: st("offline") });
  const v = await mountHook(() => useUnavailablePlatforms());
  assert.deepEqual([...v.current], [["youtube", "isn't live"]]);
  assert.deepEqual([...sendToStates(new Map([["kick", "followers-only"]]), v.current)], [["youtube", "isn't live"], ["kick", "followers-only"]]);
  assert.deepEqual([...sendToStates(new Map([["youtube", "no permission to post in this chat"]]), v.current)], [["youtube", "no permission to post in this chat"]]);
  await v.act(async () => { publishPlatformStates({ youtube: st("live") }); });
  assert.equal(v.current.size, 0, "back by itself");
  await v.unmount();
});

test("wiring: the states reach the store from the one hook; the send skips them; the saved choice is never written", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  assert.match(read("./usePlatformStates.ts"), /publishPlatformStates\(states, ownerIsTarget\)/, "usePlatformStates publishes what it reads");
  assert.match(read("../components/PopoutView.tsx"), /usePlatformStates\(/, "the pop-out (its own document) reads the states too");
  assert.match(read("../features/chat/ChatInput.tsx"), /refusals=\{sendToStates\(refusalStates, lineReach\)\}/);
  const reach = read("./platformLineReach.ts");
  assert.doesNotMatch(reach, /setDest|localStorage|chatDest|forcedDest/, "the store never touches the saved destination");
  // The copies a line is aimed at (stream-api's destPlatforms, the copies join) are the targets
  // AFTER the skip list: a skipped YouTube is not wanted, so it is not counted missed.
  const r = read("../api/chat/send/route.ts");
  assert.match(r, /destPlatforms: targets,/);
  assert.match(r, /expectedPlatforms: targets,/);
});

test("a fan-out whose only remaining target answers not_linked, AFTER the site line posted, is reported as posted — never 'link a platform first' (seen on the pair: YouTube skipped, the Twitch link answering not_linked)", () => {
  const r = stripComments(readFileSync(new URL("../api/chat/send/route.ts", import.meta.url), "utf8"));
  assert.match(r, /if \(!anyLinked && !report\.posted\) return Response\.json\(\{ error: "not_linked", platform: "all" \}, \{ status: 403 \}\);/);
  assert.doesNotMatch(r, /if \(!anyLinked\) return/);
});

// ── Review round (B1): the channel the line would actually go to decides ─────────────────────
// The states are the INSTALL's own channels. While the owner is offline and a community streamer is
// the target, a YouTube send goes to THAT streamer's channel (route.ts communityTarget), whose state
// the page cannot see: the owner's "offline" must not leave it out. The server decides, from its
// own read of the owner's states and the channel it is about to use; the page only shows it.
const { lineSkipsFor } = await import("./platformLineRule.ts");

test("REVIEW B1: community mode, the owner's YouTube offline — YouTube is NOT left out (the community channel takes the line)", () => {
  assert.deepEqual([...lineSkipsFor(["twitch", "youtube"], { youtube: st("offline") }, true)], []);
});

test("REVIEW B1: the owner's own session, YouTube ended — YouTube is left out", () => {
  assert.deepEqual([...lineSkipsFor(["twitch", "youtube"], { twitch: st("live"), youtube: st("offline") }, false)], ["youtube"]);
  assert.deepEqual([...lineSkipsFor(["twitch", "youtube"], undefined, false)], [], "no states read (a degraded status): nothing is left out");
});

test("REVIEW B1: switching between the two mid-session — the page shows 'isn't live' only while the owner's channel is the target", () => {
  publishPlatformStates({ youtube: st("offline") }, true);
  assert.deepEqual(unavailablePlatforms(), ["youtube"]);
  publishPlatformStates({ youtube: st("offline") }, false);   // a community streamer became the target
  assert.deepEqual(unavailablePlatforms(), []);
  publishPlatformStates({ youtube: st("offline") }, true);    // the owner is back as the target
  assert.deepEqual(unavailablePlatforms(), ["youtube"]);
});

test("REVIEW B1 wiring: the route decides from its own status and the channel it uses; the page's leave-out is display only", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  const r = read("../api/chat/send/route.ts");
  assert.match(r, /const toCommunity = !status\.live && !!communityTarget\(status, chosenCommunity\);/);
  assert.match(r, /const fanSkips = lineSkipsFor\(linkedTargets, status\.liveness\?\.platforms, false\);/, "the fan-out goes to the owner's channels: the owner's states decide");
  assert.match(r, /const targets = linkedTargets\.filter\(\(p\) => !skipPlatforms\.has\(p\) && !fanSkips\.has\(p\)\);/);
  assert.match(r, /const singleSkipped = !!forced_destination && lineSkipsFor\(\[forced_destination\], status\.liveness\?\.platforms, toCommunity\)\.has\(forced_destination\);/, "a single send: the channel it will use decides");
  assert.match(r, /!skipPlatforms\.has\(forced_destination\) && !singleSkipped \? forced_destination : null;/);
  assert.equal((r.match(/await getStreamStatus\(\)/g) ?? []).length, 1, "one read of the status, used by both decisions and the community routing");
  assert.doesNotMatch(read("./useSendChatMessage.ts"), /unavailablePlatforms/, "the client sends no leave-out of its own: the server decides");
  assert.match(read("../components/StreamView.tsx"), /usePlatformStates\(initialLiveness, liveness, !\(!live && shownCommunity\)\)/);
});

test("platformLineReach.ts is whole — vacuity anchor", () => {
  const raw = readFileSync(new URL("./platformLineReach.ts", import.meta.url), "utf8");
  assert.ok(raw.trimEnd().endsWith("}"), "platformLineReach.ts truncated");
});
