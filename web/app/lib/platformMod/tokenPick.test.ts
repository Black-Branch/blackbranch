// Which linked account a platform mod action runs as. One site account can hold two links for a
// platform (site.accounts is unique on the platform account), so the row whose scope is checked
// must be the row whose token is used: Twitch names the actor (moderator_id) next to the token,
// and Kick and YouTube act as whoever the token belongs to. Scripted rows and tokens, no network.
// Run: node --test app/lib/platformMod/tokenPick.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTokenPicker } from "./tokenPick.ts";
import type { LinkRow } from "../linkOrder.ts";

const BAN = "moderation:ban";
const MOD = "@mod:site.test";
const STREAMER = "@streamer:site.test";
const CHANNEL = "900";

const link = (accountId: string, scope: string | null, over: Partial<LinkRow> = {}): LinkRow =>
  ({ accountId, scope, refreshFailed: false, linkedAt: 1, ...over });

/** A picker over scripted links. `tokens` maps "matrixId|account" to a token; anything else is null. */
function picker(links: Record<string, LinkRow[]>, tokens: Record<string, string | null>, opts: { streamer?: string | null; channel?: string | null } = {}) {
  const asked: string[] = [];
  const p = createTokenPicker({
    links: async (mx) => links[mx] ?? [],
    token: async (mx, _platform, accountId) => { asked.push(`${mx}|${accountId}`); return tokens[`${mx}|${accountId}`] ?? null; },
    streamer: () => (opts.streamer === undefined ? STREAMER : opts.streamer),
    channel: () => (opts.channel === undefined ? CHANNEL : opts.channel),
  });
  return { p, asked };
}

const both = <T,>(rows: T[]): T[][] => [rows, [...rows].reverse()];

test("the mod's own link: the row whose scope was checked is the row whose token acts, in both row orders", async () => {
  for (const rows of both([link("alt", "chat:read"), link("main", `user:read ${BAN}`)])) {
    const { p, asked } = picker({ [MOD]: rows }, { [`${MOD}|alt`]: "tok-alt", [`${MOD}|main`]: "tok-main" });
    assert.deepEqual(await p.capable(MOD, "kick", BAN), { token: "tok-main", actorPlatformId: "main", actedVia: "self" });
    assert.deepEqual(asked, [`${MOD}|main`], "only the checked row's token is asked for");
  }
});

test("two links that both allow it: the same one acts whatever order the rows come in (the working, newest link)", async () => {
  const rows = [link("old", BAN, { linkedAt: 1 }), link("new", BAN, { linkedAt: 2 }), link("dead", BAN, { linkedAt: 3, refreshFailed: true })];
  for (const order of both(rows)) {
    const { p } = picker({ [MOD]: order }, { [`${MOD}|old`]: "tok-old", [`${MOD}|new`]: "tok-new", [`${MOD}|dead`]: "tok-dead" });
    const cap = await p.capable(MOD, "twitch", BAN);
    assert.ok(!("refused" in cap));
    assert.equal(cap.token, "tok-new");
    assert.equal(cap.actorPlatformId, "new", "Twitch's moderator_id is the account the token belongs to");
  }
});

test("the streamer's fallback acts as the configured channel's own link, never another of theirs, in both orders", async () => {
  for (const rows of both([link("alt", BAN, { linkedAt: 5 }), link(CHANNEL, BAN, { linkedAt: 1 })])) {
    const { p, asked } = picker({ [STREAMER]: rows }, { [`${STREAMER}|alt`]: "tok-alt", [`${STREAMER}|${CHANNEL}`]: "tok-chan" });
    assert.deepEqual(await p.capable(MOD, "kick", BAN), { token: "tok-chan", actorPlatformId: CHANNEL, actedVia: "broadcaster" });
    assert.deepEqual(asked, [`${STREAMER}|${CHANNEL}`]);
    assert.deepEqual(await p.broadcaster("youtube", BAN), { token: "tok-chan", actorPlatformId: CHANNEL, actedVia: "broadcaster" });
  }
});

test("the streamer acting as themselves acts as the channel's link when it allows it", async () => {
  for (const rows of both([link("alt", BAN, { linkedAt: 5 }), link(CHANNEL, BAN, { linkedAt: 1 })])) {
    const { p } = picker({ [STREAMER]: rows }, { [`${STREAMER}|alt`]: "tok-alt", [`${STREAMER}|${CHANNEL}`]: "tok-chan" });
    assert.deepEqual(await p.capable(STREAMER, "kick", BAN), { token: "tok-chan", actorPlatformId: CHANNEL, actedVia: "self" });
  }
});

test("only another account of the streamer's linked: refused as 'not this channel', and its token is never asked for", async () => {
  const { p, asked } = picker({ [STREAMER]: [link("alt", BAN)] }, { [`${STREAMER}|alt`]: "tok-alt" });
  assert.deepEqual(await p.capable(MOD, "kick", BAN), { refused: "link_not_channel" });
  assert.deepEqual(await p.broadcaster("kick", BAN), { refused: "link_not_channel" });
  assert.deepEqual(asked, [], "no token of a channel the action isn't for");
  assert.equal(await p.capability(MOD, "kick", BAN), null, "the availability view agrees: nobody can");
});

test("the checked row's sign-in is dead: no other row stands in; the streamer's link acts, else 'needs reconnecting'", async () => {
  const rows = [link("main", BAN), link("alt", "chat:read")];
  const tokens = { [`${MOD}|main`]: null, [`${MOD}|alt`]: "tok-alt", [`${STREAMER}|${CHANNEL}`]: "tok-chan" };
  const withStreamer = picker({ [MOD]: rows, [STREAMER]: [link(CHANNEL, BAN)] }, tokens);
  assert.deepEqual(await withStreamer.p.capable(MOD, "kick", BAN), { token: "tok-chan", actorPlatformId: CHANNEL, actedVia: "broadcaster" });
  assert.ok(!withStreamer.asked.includes(`${MOD}|alt`), "the unchecked row is never used");

  const alone = picker({ [MOD]: rows }, tokens);
  assert.deepEqual(await alone.p.capable(MOD, "kick", BAN), { refused: "needs_reconnect" });
  const streamerDead = picker({ [STREAMER]: [link(CHANNEL, BAN)] }, { [`${STREAMER}|${CHANNEL}`]: null });
  assert.deepEqual(await streamerDead.p.capable(MOD, "kick", BAN), { refused: "needs_reconnect" });
});

test("nobody allowed it: missing scope, as before; no streamer set or no channel set is no fallback", async () => {
  const noScope = picker({ [MOD]: [link("main", "chat:read")], [STREAMER]: [link(CHANNEL, "chat:read")] }, {});
  assert.deepEqual(await noScope.p.capable(MOD, "kick", BAN), { refused: "no_capable_token" });
  const noStreamer = picker({ [STREAMER]: [link(CHANNEL, BAN)] }, { [`${STREAMER}|${CHANNEL}`]: "tok" }, { streamer: null });
  assert.deepEqual(await noStreamer.p.capable(MOD, "kick", BAN), { refused: "no_capable_token" });
  const noChannel = picker({ [STREAMER]: [link(CHANNEL, BAN)] }, { [`${STREAMER}|${CHANNEL}`]: "tok" }, { channel: null });
  assert.deepEqual(await noChannel.p.capable(MOD, "kick", BAN), { refused: "no_capable_token" });
  assert.deepEqual(noChannel.asked, []);
});

test("the availability view names the same actor the action would use", async () => {
  const p = picker({ [MOD]: [link("alt", "chat:read")], [STREAMER]: [link("alt2", BAN), link(CHANNEL, BAN)] }, {}).p;
  assert.equal(await p.capability(MOD, "kick", BAN), "broadcaster");
  const own = picker({ [MOD]: [link("alt", "chat:read"), link("main", BAN)] }, {}).p;
  assert.equal(await own.capability(MOD, "kick", BAN), "self");
  const wrong = picker({ [STREAMER]: [link("alt2", BAN)] }, {}).p;
  assert.equal(await wrong.capability(MOD, "kick", BAN), null);
});

test("RESTART: the choice is made from the rows each time, so a fresh process picks the same account", async () => {
  const rows = [link("a", BAN, { linkedAt: 1 }), link("b", BAN, { linkedAt: 2 })];
  const tokens = { [`${MOD}|a`]: "tok-a", [`${MOD}|b`]: "tok-b" };
  const before = await picker({ [MOD]: rows }, tokens).p.capable(MOD, "kick", BAN);
  const after = await picker({ [MOD]: [...rows].reverse() }, tokens).p.capable(MOD, "kick", BAN);
  assert.deepEqual(after, before);
  assert.ok(!("refused" in after) && after.actorPlatformId === "b");
});

test("RETRY: a refusal is not remembered; once the streamer links the channel, the retry acts as it", async () => {
  const links: Record<string, LinkRow[]> = { [STREAMER]: [link("alt", BAN)] };
  const { p } = picker(links, { [`${STREAMER}|${CHANNEL}`]: "tok-chan" });
  assert.deepEqual(await p.capable(MOD, "kick", BAN), { refused: "link_not_channel" });
  links[STREAMER] = [link("alt", BAN), link(CHANNEL, BAN)];
  assert.deepEqual(await p.capable(MOD, "kick", BAN), { token: "tok-chan", actorPlatformId: CHANNEL, actedVia: "broadcaster" });
});
