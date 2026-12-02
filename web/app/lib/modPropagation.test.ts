// Which platforms a ban reached: the rows a fan-out writes, read back into one line, the ✗ on
// history and Bans rows, and a Retry that re-runs the failures.
// Run: node --test app/lib/modPropagation.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { outcomesOf, propagationLine, removalLine, failedPlatforms, failedByBatch, awaitPropagation, retryFailed, type ActionRow } from "./modPropagation.ts";
import { stripComments } from "./testSource.ts";

const row = (id: number, platform: string, ok: boolean, detail: string | null = null, status: number | null = null, action = "ban"): ActionRow =>
  ({ id, platform, action, ok, status, detail });

const BATCH = [
  row(1, "twitch", true),
  row(2, "kick", false, "no_capable_token"),
  row(3, "youtube", false, "target_no_youtube_id"),
  row(4, "streamplace", false, "unsupported"),
];

test("one line in words: done, could not and why, not there; no moderation API is left out", () => {
  assert.equal(propagationLine(outcomesOf(BATCH)), "Twitch: done · Kick: could not (missing scope) · YouTube: not on YouTube");
});

test("a link that can't act says what to do: reconnect it, or link the channel's own account", () => {
  const line = propagationLine(outcomesOf([row(1, "twitch", false, "needs_reconnect"), row(2, "kick", false, "link_not_channel")]));
  assert.equal(line, "Twitch: could not (needs reconnecting) · Kick: could not (needs reconnecting as this channel)");
});

test("a platform this install has not set up is left out; an HTTP refusal says its code", () => {
  const line = propagationLine(outcomesOf([row(1, "twitch", false, "twitch_broadcaster_unset"), row(2, "kick", false, "Forbidden", 403)]));
  assert.equal(line, "Kick: could not (refused, 403)");
});

test("a retry joins the batch: the newest row per platform is the answer", () => {
  const after = [...BATCH, row(9, "kick", true)];
  assert.equal(propagationLine(outcomesOf(after)), "Twitch: done · Kick: done · YouTube: not on YouTube");
  assert.deepEqual(failedPlatforms(after), []);
  assert.deepEqual(failedPlatforms(BATCH), ["kick"], "only a failure is a ✗ — not a skip, not a missing API");
});

test("already banned there is a success with no Retry; waiting for the next stream is not a failure (task 111)", () => {
  const rows = [row(1, "twitch", true, "already_banned", 400), row(2, "youtube", false, "waiting_for_stream"), row(3, "kick", false, "Forbidden", 403)];
  const o = outcomesOf(rows);
  assert.deepEqual(o.map((x) => [x.platform, x.state, x.retryable]), [["twitch", "already", false], ["kick", "failed", true], ["youtube", "waiting", false]]);
  assert.equal(propagationLine(o), "Twitch: already banned there · Kick: could not (refused, 403) · YouTube: waiting for the next stream");
  assert.deepEqual(failedPlatforms(rows), ["kick"], "a waiting YouTube ban marked the row ✗");
});

test("YouTube could not be asked is a failure with a Retry, told apart from not live; a lifted waiting ban says so", () => {
  const o = outcomesOf([row(1, "youtube", false, "youtube_unreachable")]);
  assert.equal(propagationLine(o), "YouTube: could not (YouTube could not be asked)");
  assert.equal(o[0]!.retryable, true);
  assert.equal(propagationLine(outcomesOf([row(1, "youtube", false, "waiting_for_stream"), row(2, "youtube", true, "waiting_cancelled")])),
    "YouTube: lifted before the next stream");
});

test("only a ban, timeout or unban is offered a Retry", () => {
  assert.equal(outcomesOf([row(1, "kick", false, "x", 500, "ban")])[0]!.retryable, true);
  assert.equal(outcomesOf([row(1, "kick", false, "x", 500, "purge")])[0]!.retryable, false);
});

test("failedByBatch: the ✗ list per batch, read in one query", async () => {
  const seen: unknown[][] = [];
  const q = async (_sql: string, params: unknown[]) => {
    seen.push(params);
    return { rows: [
      { id: 1, batch_id: "a", platform: "twitch", action: "ban", ok: true, status: null, detail: null },
      { id: 2, batch_id: "a", platform: "kick", action: "ban", ok: false, status: 500, detail: "x" },
      { id: 3, batch_id: "b", platform: "kick", action: "ban", ok: true, status: null, detail: null },
    ] };
  };
  const m = await failedByBatch(q, ["a", "b", "a", ""]);
  assert.deepEqual([...m], [["a", ["kick"]]]);
  assert.deepEqual(seen, [[["a", "b"]]]);
  assert.equal((await failedByBatch(q, [])).size, 0);
});

// A ban's purge (ticket #228) writes its rows into the ban's batch: the ban's answer per platform
// stays the ban's, and the removal reads as its own part of the line.
const BAN_AND_PURGE = [
  row(1, "twitch", true),
  row(2, "kick", true),
  row(3, "youtube", true, null, 200),
  row(4, "kick", true, "deleted 2/2", null, "purge"),
  row(5, "youtube", true, "no_api_message_ids (3 innertube-only)", null, "purge"),
];

test("a ban's purge rows never stand in for the ban's own answer", () => {
  assert.equal(propagationLine(outcomesOf(BAN_AND_PURGE)), "Twitch: done · Kick: done · YouTube: done");
  const failedPurge = [...BAN_AND_PURGE, row(6, "kick", false, "no_capable_token", null, "purge")];
  assert.deepEqual(failedPlatforms(failedPurge), [], "a purge that did not reach Kick marked the BAN ✗");
});

test("what was removed: the site's count, Twitch with the ban, Kick by id, and YouTube said plainly", () => {
  assert.equal(removalLine(BAN_AND_PURGE, 5),
    "Messages: 5 removed here · Twitch clears them with the ban · Kick 2 removed · YouTube can't remove their earlier messages from here");
  assert.equal(removalLine([row(1, "twitch", true, null, null, "timeout"), row(2, "youtube", true, "deleted 1/2", 200, "purge"),
    row(3, "kick", true, "no_messages", null, "purge")], 2),
    "Messages: 2 removed here · Twitch clears them with the timeout · YouTube 1 of 2 removed");
  assert.equal(removalLine([row(1, "twitch", false, "no_capable_token"), row(2, "youtube", false, "not_live", null, "purge")], 0),
    "Messages: none to remove here · YouTube not removed (not live)", "a ban that did not land on Twitch clears nothing there");
  assert.equal(removalLine(BAN_AND_PURGE, null), null, "a ban with the switch off says nothing about messages");
  assert.equal(removalLine([], 3, { clickedSkipped: true }), "Messages: 3 removed here · the clicked message could not be removed");
  assert.equal(removalLine([], null, { purgeFailed: true }), "Messages: couldn't be removed. Purge them by hand.",
    "a purge that failed after the ban read as no purge at all");
});

test("with a purge the status line also waits for Kick's and YouTube's removal rows", async () => {
  const urls = stubFetch([BAN_AND_PURGE.slice(0, 3), BAN_AND_PURGE.slice(0, 4), BAN_AND_PURGE]);
  const out = await awaitPropagation({ batchId: "a", platforms: ["twitch", "kick", "youtube"], purged: 5 }, { sleep: async () => {} });
  assert.equal(urls.length, 3, "the line was read before the removal had answered");
  assert.equal(propagationLine(out), "Twitch: done · Kick: done · YouTube: done");
});

function stubFetch(answers: ActionRow[][]) {
  const urls: { url: string; body?: unknown }[] = [];
  let i = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const actions = answers[Math.min(i++, answers.length - 1)];
    return new Response(JSON.stringify({ actions }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return urls;
}

test("the status line waits until every platform the route named has answered", async () => {
  const urls = stubFetch([[BATCH[0]!], [BATCH[0]!, BATCH[1]!], BATCH]);
  const out = await awaitPropagation({ batchId: "a", platforms: ["twitch", "kick", "youtube", "streamplace"] }, { sleep: async () => {} });
  assert.equal(urls.length, 3);
  assert.match(urls[0]!.url, /^\/api\/mod\/platform-actions\?batchId=a&limit=50$/);
  assert.equal(propagationLine(out), "Twitch: done · Kick: could not (missing scope) · YouTube: not on YouTube");
});

test("Retry re-runs each retryable failure by its row id", async () => {
  const urls = stubFetch([[]]);
  await retryFailed(outcomesOf(BATCH));
  assert.deepEqual(urls, [{ url: "/api/mod/platform-actions/retry", body: { id: 2 } }]);
});

test("the ban route tags its fan-out with a batch and returns it; a retry keeps the batch", () => {
  const read = (rel: string) => stripComments(readFileSync(new URL(rel, import.meta.url), "utf8"));
  const ban = read("../api/mod/ban/route.ts");
  // Every linked account's fan-out carries the one batch (a ban acts on each account).
  assert.match(ban, /const platforms = fanOutBan\(a\.mod, targetId, a\.durationMinutes, a\.reason, a\.batchId\);\s*return \{ applied: true, previous, platforms, keptIdentities \};/);
  assert.match(ban, /const action: BanAction = \{ mod, durationMinutes, expiresAt, reason, override: body\.override === true, batchId, covered: targets \};/);
  assert.match(ban, /const who = \(await reachedText\(targets, named\)\) \?\? named\.who;\s*return Response\.json\(\{ ok: true, applied: true, target: targetId \?\? canonicalId, who, expiresAt, previous: first\.previous, batchId, platforms, accounts: targets\.length, accountIds: targets, identitiesKeepBan, purged, purgeFailed, clickedSkipped: clicked === "invalid" \}\);/);
  assert.match(ban, /for \(const p of fanOutUnban\(mod, t, batchId\)\) platforms\.add\(p\);\s*\}\s*await pushChatBan\(chatBanBody\(\{ matrixIds: targets, canonicalId, expiresAt: null, lift: true \}\)\);\s*await requestReconcile\(\);\s*return Response\.json\(\{ ok: true, target: targetId \?\? canonicalId, who: \(await reachedText\(targets, named\)\) \?\? named\.who, batchId, platforms: \[\.\.\.platforms\], accounts: targets\.length \}\);\s*\}\s*$/, "vacuity anchor: the unban's end");
  const retry = read("../api/mod/platform-actions/retry/route.ts");
  for (const call of ["banOnTwitch(mod, row.target_id, dur, null, row.batch_id)", "banOnKick(mod, row.target_id, dur, null, row.batch_id)",
    "banOnYouTube(mod, row.target_id, dur, row.batch_id)", "unbanOnTwitch(mod, row.target_id, row.batch_id)",
    "unbanOnKick(mod, row.target_id, row.batch_id)", "unbanOnYouTube(mod, row.target_id, row.batch_id)"]) {
    assert.ok(retry.includes(call), call);
  }
  const fan = read("./platformMod/index.ts");
  assert.match(fan, /ok: false, detail: "unsupported", batchId \}\);/);
});

test("the result stays until dismissed or the next action (task 111: it vanished after 15 seconds)", async (t) => {
  stubFetch([[row(1, "twitch", true)]]);
  const { trackPropagation, statusLines, dismissLine } = await import("./modPropagation.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  trackPropagation("Banned", { batchId: "keep-1", platforms: ["twitch"] });
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(statusLines().filter((l) => l.fan.batchId === "keep-1").length, 1, "the result went away on its own");
  trackPropagation("Timed out 10 minutes", { batchId: "keep-2", platforms: ["twitch"] });
  assert.deepEqual(statusLines().map((l) => l.fan.batchId), ["keep-2"], "acting again leaves the old result up beside the new one");
  dismissLine(statusLines()[0]!.id);
  assert.equal(statusLines().length, 0);
});

// ── A purge says how far it got (task 112) ──────────────────────────────────────
const restOfP = () => (import("./modPropagation.ts") as Promise<{ restOf?: (rows: ActionRow[]) => string[] }>);

test("a purge by itself: each platform in words, 'nothing to remove' included, and how far it got", () => {
  const rows = [row(1, "twitch", true, "1s_timeout_clear", 204, "purge"), row(2, "kick", true, "no_messages", null, "purge"),
    row(3, "youtube", false, "deleted 25/61 more_left", 204, "purge")];
  assert.equal(propagationLine(outcomesOf(rows)), "Twitch: done · Kick: nothing to remove · YouTube: 25 of 61 removed");
  assert.equal(outcomesOf(rows).find((o) => o.platform === "youtube")!.retryable, false, "the rest is Remove the rest, never a Retry");
  const spent = [row(4, "youtube", false, "deleted 39/61 allowance_spent", 204, "purge")];
  assert.equal(propagationLine(outcomesOf(spent)), "YouTube: 39 of 61 removed (today's YouTube allowance for removals is used up)");
  assert.equal(propagationLine(outcomesOf([row(5, "youtube", true, "deleted 61/61", 204, "purge")])), "YouTube: 61 removed");
  assert.equal(propagationLine(outcomesOf([row(6, "youtube", true, "no_api_message_ids (3 innertube-only)", null, "purge")])),
    "YouTube: can't remove their earlier messages from here");
  // The old row shape (before task 112) still reads.
  assert.equal(propagationLine(outcomesOf([row(7, "youtube", false, "deleted 25/25 (capped_25)", 204, "purge")])), "YouTube: 25 removed");
});

test("Remove the rest is offered exactly where more remain and the day's share is not spent", async () => {
  const { restOf } = await restOfP();
  assert.ok(restOf, "restOf is missing");
  assert.deepEqual(restOf([row(1, "youtube", false, "deleted 25/61 more_left", 204, "purge"), row(2, "kick", false, "deleted 50/120 more_left", 204, "purge"),
    row(3, "twitch", true, "1s_timeout_clear", 204, "purge")]), ["kick", "youtube"]);
  assert.deepEqual(restOf([row(1, "youtube", false, "deleted 25/61 more_left", 204, "purge"), row(4, "youtube", true, "deleted 61/61", 204, "purge")]), [],
    "the newest row per platform is the answer");
  assert.deepEqual(restOf([row(1, "youtube", false, "deleted 39/61 allowance_spent", 204, "purge")]), []);
  // A ban's purge rows read the same way.
  assert.deepEqual(restOf([row(1, "youtube", true, null, 200, "ban"), row(2, "youtube", false, "deleted 25/30 more_left", 204, "purge")]), ["youtube"]);
});

// ── An action on two site accounts (task 112, from task 111's last review) ─────────────────────
test("a two-account unban: each platform's answer is the worst of its accounts' rows, 'more left' keeps its Retry", () => {
  const two = (id: number, platform: string, ok: boolean, detail: string | null, targetId: string): ActionRow =>
    ({ ...row(id, platform, ok, detail, null, "unban"), targetId });
  const rows = [
    two(1, "youtube", false, "unban_more_left", "@a:site.test"),
    two(2, "youtube", true, null, "@b:site.test"),
    two(3, "twitch", true, null, "@a:site.test"),
    two(4, "twitch", true, null, "@b:site.test"),
  ];
  const yt = outcomesOf(rows).find((o) => o.platform === "youtube")!;
  assert.equal(propagationLine([yt]), "YouTube: 5 lifted, more left", "the newer row of the other account hid what is left");
  assert.equal(yt.retryable, true, "the Retry that carries on stays");
  assert.equal(yt.rowId, 1, "Retry re-runs the account that has more left");
  // One account not on a platform, the other done there: done (nothing left to do anywhere).
  assert.equal(propagationLine(outcomesOf([two(5, "kick", false, "target_no_kick_id", "@a:site.test"), two(6, "kick", true, null, "@b:site.test")])), "Kick: done");
  // A retry of one account joins the batch: its newest row replaces only that account's.
  assert.equal(propagationLine(outcomesOf([...rows, two(7, "youtube", true, null, "@a:site.test")])), "Twitch: done · YouTube: done");
});

test("a two-account purge: the platform says the one that is not finished", () => {
  const two = (id: number, detail: string, targetId: string): ActionRow => ({ ...row(id, "youtube", detail.endsWith("61/61") || detail === "deleted 2/2", detail, 204, "purge"), targetId });
  const rows = [two(1, "deleted 25/61 more_left", "@a:site.test"), two(2, "deleted 2/2", "@b:site.test")];
  assert.equal(propagationLine(outcomesOf(rows)), "YouTube: 25 of 61 removed", "a finished account's newer row hid the other's 'more left'");
});

test("held by an earlier press: the line says so and Remove the rest stays (no database)", async () => {
  const { restOf } = await restOfP();
  const held = [row(1, "youtube", false, "deleted 0/2 held_2", null, "purge")];
  assert.deepEqual(restOf!(held), ["youtube"], "held ids were stranded: Remove the rest left the line");
  assert.equal(removalLine(held, 0), "Messages: none to remove here · YouTube 0 of 2 removed (2 still with an earlier press)");
  assert.equal(propagationLine(outcomesOf(held)), "YouTube: 0 of 2 removed (2 still with an earlier press)");
  // Some removed, some still held, none left free: the same.
  assert.deepEqual(restOf!([row(2, "kick", false, "deleted 48/50 held_2", 204, "purge")]), ["kick"]);
  assert.equal(propagationLine(outcomesOf([row(2, "kick", false, "deleted 48/50 held_2", 204, "purge")])), "Kick: 48 of 50 removed (2 still with an earlier press)");
});
