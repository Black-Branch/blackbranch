// How a platform's chat failures are classified:
//  - Kick's bare 403 "Forbidden" names no cause (followers-only, a ban, a timeout and a
//    subscribers-only chat all answer the same word), so it is read from TWO signals Kick does
//    publish: the chat's modes (`/api/v2/channels/<slug>/chatroom`) and the sender's standing in
//    the channel (`/api/v2/channels/<slug>/users/<name>`: following_since, banned). ADR 0151.
//  - The 11-06 defect: the old check read `chatroom.followers_mode` off `/api/v2/channels/<slug>`
//    — a stale field that said false all night while the chat WAS followers-only — so every one
//    of one sender's 58 copies was filed as infrastructure (`kick.http_403`) and the sender was
//    told nothing.
//  - a refusal sentence on a 429 is the channel's mode, not infrastructure.
//  - a TypeError from our own code is silent to viewers but its stack is logged, rate-limited.
// Fixtures are the real answers' SHAPES (read 2026-11-08 from the VM, read-only), values for the
// mode fields as Kick sent them, every name replaced; no chat text anywhere.
// Run: node --test app/lib/kickForbidden.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  kickForbiddenOutcome, kickChatModes, kickStanding, refusalByClass, bodyShape, thrownFailure,
  deliveryFailureKind, failureOf, deliveredPlatforms, FOLLOWERS_ONLY, SUBSCRIBERS_ONLY, BANNED_THERE,
} from "./sendDelivery.ts";

const KICK_403 = { data: {}, message: "Forbidden" };

// /api/v2/channels/<slug>/chatroom, 2026-11-08 (followers-only on, 1 minute; account age 1 day).
const CHATROOM_FOLLOWERS_ON = {
  id: 1, slow_mode: { enabled: false, message_interval: 0 }, subscribers_mode: { enabled: false },
  followers_mode: { enabled: true, min_duration: 1 }, emotes_mode: { enabled: false },
  account_age: { enabled: true, min_duration: 1440 }, pinned_message: null,
  show_quick_emotes: { enabled: false }, show_banners: { enabled: false },
};
const CHATROOM_OPEN = { ...CHATROOM_FOLLOWERS_ON, followers_mode: { enabled: false, min_duration: 0 } };
const CHATROOM_SUBS = { ...CHATROOM_OPEN, subscribers_mode: { enabled: true } };
// /api/v2/channels/<slug> at the same minute: its legacy `chatroom.followers_mode` said FALSE.
const CHANNEL_LEGACY = { id: 2, user_id: 3, slug: "channel", is_banned: false, chatroom: { id: 1, followers_mode: false, chat_mode: "public" } };

// /api/v2/channels/<slug>/users/<name>, the 11-06 sender (bossett's shape): not following, not banned.
const STANDING_NOT_FOLLOWING = {
  id: 10, username: "viewer", slug: "viewer", profile_pic: null, is_staff: false, is_channel_owner: false,
  is_moderator: false, badges: [], badges_v2: [], following_since: null, subscribed_for: 0, banned: null,
  created_at: "2026-06-19T00:00:00.000000Z",
};
const NOW = Date.parse("2026-11-07T04:26:18Z"); // the first refused line, 20:26 PT
const followed = (msAgo: number) => ({ ...STANDING_NOT_FOLLOWING, following_since: new Date(NOW - msAgo).toISOString() });
const banned = (b: Record<string, unknown>) => ({ ...STANDING_NOT_FOLLOWING, banned: { id: 9, ...b } });

test("parsers: the chat's modes and the sender's standing, as Kick sends them; anything else is unreadable", () => {
  assert.deepEqual(kickChatModes(CHATROOM_FOLLOWERS_ON), { followers: true, followMinutes: 1, subscribers: false });
  assert.equal(kickChatModes(CHANNEL_LEGACY), null, "the channel page's stale boolean is NOT the chat's mode");
  assert.equal(kickChatModes(null), null);
  assert.equal(kickChatModes({ followers_mode: "on" }), null);
  assert.deepEqual(kickStanding(STANDING_NOT_FOLLOWING, NOW), { followingSince: null, banned: null, subscribed: false, exempt: false });
  assert.deepEqual(kickStanding(followed(60_000), NOW), { followingSince: NOW - 60_000, banned: null, subscribed: false, exempt: false });
  assert.equal(kickStanding({ ...STANDING_NOT_FOLLOWING, is_channel_owner: true }, NOW)?.exempt, true);
  assert.equal(kickStanding({ ...STANDING_NOT_FOLLOWING, is_moderator: true }, NOW)?.exempt, true);
  assert.equal(kickStanding({ id: 10 }, NOW), null, "no following_since key: not the answer we read");
  assert.equal(kickStanding("Forbidden", NOW), null);
  assert.equal(kickStanding(banned({ permanent: true, expires_at: null }), NOW)?.banned, "permanent");
  assert.equal(kickStanding(banned({ permanent: false, expires_at: "2026-11-07T05:00:00Z" }), NOW)?.banned, "timeout");
  assert.equal(kickStanding(banned({ expires_at: "2026-11-07T05:00:00Z" }), NOW)?.banned, "timeout");
  assert.equal(kickStanding(banned({ permanent: false, expires_at: "2026-11-07T04:00:00Z" }), NOW)?.banned, null, "a timeout that ended is no ban");
});

test("11-06: the refused sender (not following, not banned) on the followers-only chat is a followers-only refusal — persistent", () => {
  assert.equal(refusalByClass(403, KICK_403), null, "'Forbidden' is the status in words, not a refusal by itself");
  const out = kickForbiddenOutcome(kickChatModes(CHATROOM_FOLLOWERS_ON), kickStanding(STANDING_NOT_FOLLOWING, NOW), NOW);
  assert.deepEqual(out, { refused: true, reason: FOLLOWERS_ONLY });
  assert.equal(deliveryFailureKind({ platform: "kick", error: "refused", reason: FOLLOWERS_ONLY }), "persistent");
  assert.notEqual(deliveryFailureKind(failureOf("kick", { error: "refused", reason: FOLLOWERS_ONLY })), "infrastructure",
    "a viewer refusal is never counted as upstream failure");
});

test("11-08: the second refused sender (no_truce's shape: not following, not banned) is followers-only too; the owner, who does not follow, is never told to", () => {
  const modes = kickChatModes(CHATROOM_FOLLOWERS_ON);
  assert.deepEqual(kickForbiddenOutcome(modes, kickStanding({ ...STANDING_NOT_FOLLOWING, id: 11 }, NOW), NOW), { refused: true, reason: FOLLOWERS_ONLY });
  for (const role of [{ is_channel_owner: true }, { is_moderator: true }]) {
    assert.deepEqual(kickForbiddenOutcome(modes, kickStanding({ ...STANDING_NOT_FOLLOWING, ...role }, NOW), NOW),
      { error: "unavailable", reason: "upstream", code: "kick.http_403_unexplained" }, "the chat's modes pass owners and moderators by");
  }
});

test("a new follower inside the chat's minimum follow time is still followers-only; past it, the 403 is unexplained", () => {
  const modes = kickChatModes(CHATROOM_FOLLOWERS_ON);
  assert.deepEqual(kickForbiddenOutcome(modes, kickStanding(followed(30_000), NOW), NOW), { refused: true, reason: FOLLOWERS_ONLY });
  assert.deepEqual(kickForbiddenOutcome(modes, kickStanding(followed(5 * 60_000), NOW), NOW),
    { error: "unavailable", reason: "upstream", code: "kick.http_403_unexplained" });
});

test("a ban or a timeout on Kick is said as one, whatever the chat's mode — even when the mode cannot be read", () => {
  for (const modes of [kickChatModes(CHATROOM_FOLLOWERS_ON), kickChatModes(CHATROOM_OPEN), null]) {
    assert.deepEqual(kickForbiddenOutcome(modes, kickStanding(banned({ permanent: true }), NOW), NOW), { refused: true, reason: BANNED_THERE });
    const t = kickForbiddenOutcome(modes, kickStanding(banned({ permanent: false, expires_at: "2026-11-07T05:00:00Z" }), NOW), NOW);
    assert.deepEqual(t, { refused: true, reason: "you're timed out there" });
    assert.equal(deliveryFailureKind(failureOf("kick", { error: "refused", reason: (t as { reason: string }).reason })), "transient", "a timeout passes");
  }
});

test("a subscribers-only chat and a sender who isn't subscribed is subscribers-only", () => {
  assert.deepEqual(kickForbiddenOutcome(kickChatModes(CHATROOM_SUBS), kickStanding(STANDING_NOT_FOLLOWING, NOW), NOW), { refused: true, reason: SUBSCRIBERS_ONLY });
});

test("never assumed: an open chat, or either signal unreadable (bot protection, a timeout), stays silent infrastructure", () => {
  assert.deepEqual(kickForbiddenOutcome(kickChatModes(CHATROOM_OPEN), kickStanding(STANDING_NOT_FOLLOWING, NOW), NOW),
    { error: "unavailable", reason: "upstream", code: "kick.http_403_unexplained" }, "an open chat: not following is not the cause");
  for (const [modes, standing] of [[null, kickStanding(STANDING_NOT_FOLLOWING, NOW)], [kickChatModes(CHATROOM_FOLLOWERS_ON), null], [null, null]] as const) {
    const out = kickForbiddenOutcome(modes, standing, NOW);
    assert.deepEqual(out, { error: "unavailable", reason: "upstream", code: "kick.http_403" });
    assert.equal(deliveryFailureKind(failureOf("kick", out as { error: string; reason?: string })), "infrastructure");
  }
});

test("failureOf carries a follow target (https only, bounded) and never the provider code", () => {
  const follow = { url: "https://kick.com/channel", name: "Streamer" };
  assert.deepEqual(failureOf("kick", { error: "refused", reason: FOLLOWERS_ONLY, follow }), { platform: "kick", error: "refused", reason: FOLLOWERS_ONLY, follow });
  assert.deepEqual(failureOf("kick", { error: "refused", reason: FOLLOWERS_ONLY, follow: { url: "javascript:alert(1)" } }), { platform: "kick", error: "refused", reason: FOLLOWERS_ONLY });
  assert.deepEqual(failureOf("kick", { error: "unavailable", reason: "upstream", code: "kick.http_403" } as { error: string; reason?: string }), { platform: "kick", error: "unavailable", reason: "upstream" });
});

test("deliveredPlatforms: where the route says the copy landed — the fan-out list or the one platform, never the site", () => {
  assert.deepEqual(deliveredPlatforms({ sentTo: "all", platforms: ["twitch", "kick"] }), ["twitch", "kick"]);
  assert.deepEqual(deliveredPlatforms({ sentTo: "kick" }), ["kick"]);
  assert.deepEqual(deliveredPlatforms({ sentTo: "all", platforms: ["kick", "<x>", 3] }), ["kick"]);
  assert.deepEqual(deliveredPlatforms({ ok: true, failed: [{ platform: "kick", error: "refused" }] }), []);
  assert.deepEqual(deliveredPlatforms(null), []);
  const hook = readFileSync(new URL("./useSendChatMessage.ts", import.meta.url), "utf8");
  assert.match(hook, /const delivered = deliveredPlatforms\(d\);[\s\S]*recordDelivered\(delivered\);/, "the send hook tells the refusal store what landed");
  assert.match(hook.trimEnd(), /\}$/);
  const input = readFileSync(new URL("../features/chat/ChatInput.tsx", import.meta.url), "utf8");
  // Follow re-picks the platform, so the next line tries it: refusalAction gives a link action
  // `retryDestination(platform)` (run in deadLink.test.ts); ChatInput hands it the platform.
  assert.match(input, /action: refusalAction\(refusal\.action, refusal\.platform\)/,
    "Follow re-picks the platform, so the next line tries it");
  const refusals = readFileSync(new URL("./platformRefusals.ts", import.meta.url), "utf8");
  assert.match(refusals, /return \{ label: a\.label, href: a\.href, onClick: \(\) => retryDestination\(platform\) \};/);
  assert.match(input.trimEnd(), /\}$/);
});

test("a sentence wins over the status: a 429 saying 'slow mode' is the channel's mode, a bare one is not", () => {
  assert.deepEqual(refusalByClass(429, { message: "Chatroom is in slow mode, please wait" }), { refused: true, reason: "Chatroom is in slow mode, please wait" });
  assert.deepEqual(refusalByClass(400, { message: "You must follow this channel to chat" }), { refused: true, reason: FOLLOWERS_ONLY });
  assert.equal(refusalByClass(429, { message: "Too Many Requests" }), null, "a bare rate-limit sentence stays infrastructure");
  assert.equal(refusalByClass(429, null), null);
});

test("the log line carries the body's shape, never its text", () => {
  assert.equal(bodyShape(KICK_403), "{data:{},message:string}");
  assert.equal(bodyShape({ error: { errors: [{ reason: "x" }] } }), "{error:{errors:[…]}}");
  assert.doesNotMatch(bodyShape({ message: "casey said hi" }), /casey/);
});

test("a TypeError from our own code is internal, silent, and its stack is logged once per 10 minutes (retry: the second throw is quiet)", () => {
  const lines: string[] = [];
  const log = { error: (l: string) => lines.push(l) };
  const bug = new TypeError("Cannot read properties of undefined (reading 'id')");
  assert.deepEqual(thrownFailure(bug, 1_000, log), { error: "unavailable", reason: "internal", code: "type_error" });
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /Cannot read properties of undefined/);
  thrownFailure(bug, 60_000, log);
  assert.equal(lines.length, 1, "a repeat inside 10 minutes is not logged");
  thrownFailure(bug, 1_000 + 10 * 60_000, log);
  assert.equal(lines.length, 2, "after 10 minutes it is logged again");
  // fetch's own network failure is still the network, and logs nothing.
  assert.deepEqual(thrownFailure(new TypeError("fetch failed"), 0, log), { error: "unavailable", reason: "upstream", code: "network" });
  assert.equal(lines.length, 2);
});

test("wiring: the Kick sender asks the class rule first, then the status, then BOTH signals for a bare 403, and logs only shapes", () => {
  const src = readFileSync(new URL("./platformChat.ts", import.meta.url), "utf8");
  const known = src.indexOf("const refusal = refusalByClass(res.status, body);");
  const down = src.indexOf('const down = httpUnavailable("kick", res.status);');
  const forb = src.indexOf("kickForbiddenOutcome(modes, standing)");
  assert.ok(known > 0 && down > known && forb > down, "order: class rule → infrastructure → the two signals");
  assert.match(src, /\/api\/v2\/channels\/\$\{encodeURIComponent\(key\)\}\/chatroom`/, "the chat's modes come from the chatroom answer");
  assert.match(src, /\/api\/v2\/channels\/\$\{encodeURIComponent\(key\)\}\/users\/\$\{encodeURIComponent\(name\)\}`/, "the sender's standing");
  assert.doesNotMatch(src, /chatroom\?\.followers_mode/, "the stale channel-page boolean is gone from the decision");
  assert.doesNotMatch(src, /console\.error\("\[platformChat:kick\]", res\.status, text\)/, "the body text is no longer logged");
  // The follow target comes from the install's settings, never a literal channel (followTarget.ts).
  const follow = readFileSync(new URL("./followTarget.ts", import.meta.url), "utf8");
  assert.match(follow, /instanceString\("platform\.kick\.slug"\)/);
  assert.match(follow, /instanceString\("streamer\.displayName"\)/);
  assert.match(src, /return withFollow\(result, followTarget\(platform, target\)\);/);
  // YouTube: an unread /live page with no earlier video is unavailable, not "not live".
  assert.match(src, /if \(!videoId && !pageRes\?\.ok\) \{/);
  assert.match(src, /code: "youtube\.live_page" \}/);
  // Vacuity anchor: the file was read to its END (a truncated read would pass the negatives).
  assert.match(src.trimEnd(), /\}$/);
  assert.match(src, /export async function sendToPlatform\(/);
});
