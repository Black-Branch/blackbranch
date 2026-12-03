// The room header's topic line (ROADMAP 24a slice 2, task 42): the room's own topic, never the
// Discord bridge's bookkeeping. The defect: a bridged room's header read
// "— #general Channel ID: … Guild ID: …", because the bridge (OOYE) writes its ids into the topic.
// Fixtures are OOYE's own shapes (create-room.js convertNameAndTopic, unchanged from v3.7 to v3.8.3) with made-up ids; the
// bridge state is the shape it writes (install/fixtures/community/ooye-linked.json).
// Run: node --test app/lib/roomTopic.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ownTopic, roomTopic } from "./roomTopic.ts";

const CH = "100000000000000201";
const GUILD = "100000000000000101";
const FOOT = `Channel ID: ${CH}\nGuild ID: ${GUILD}`;

/** A room's state as roomTopic reads it: m.room.topic and the bridge events. */
function room(state: { topic?: unknown; bridges?: Array<{ type: string; content: unknown }> }) {
  return {
    currentState: {
      getStateEvents: (type: string, key?: string) => {
        if (type === "m.room.topic") return key === "" && state.topic !== undefined ? { getContent: () => ({ topic: state.topic }) } : null;
        return (state.bridges ?? []).filter((b) => b.type === type).map((b) => ({ getContent: () => b.content }));
      },
    },
  } as never;
}
const ooye = (name: string) => ({
  type: "uk.half-shot.bridge",
  content: {
    bridgebot: "@_ooye_bot:example.test",
    channel: { displayname: name, external_url: `https://discord.com/channels/${GUILD}/${CH}`, id: CH },
    network: { displayname: "Stand-in Discord server", id: GUILD },
    protocol: { displayname: "Discord", id: "discord" },
  },
});

test("the defect: OOYE's bookkeeping never reaches the header — in each of the four shapes it writes", () => {
  // The room kept its own name ("General" for #general): "#<channel>[ | <topic>]" + the ids.
  assert.equal(ownTopic(`#general\n\n${FOOT}`, ["general"]), "", "no topic of its own: nothing");
  assert.equal(ownTopic(`#general | Say hello and keep it friendly\n\n${FOOT}`, ["general"]), "Say hello and keep it friendly");
  // The room took the channel's name: "[<topic>\n\n]" + the ids.
  assert.equal(ownTopic(FOOT, ["general"]), "");
  assert.equal(ownTopic(`Say hello\n\n${FOOT}`, ["general"]), "Say hello");
});

test("the room's own topic shows; a real multi-line topic becomes one line", () => {
  assert.equal(ownTopic("Politics and the news, be kind"), "Politics and the news, be kind");
  assert.equal(ownTopic("Rules:\n1. be kind\n\n2. no spam  "), "Rules: 1. be kind 2. no spam");
  // A topic that merely mentions ids, or starts with a hash, is the room's own words.
  assert.equal(ownTopic("Ask for your Channel ID: 123456 in #help"), "Ask for your Channel ID: 123456 in #help");
  assert.equal(ownTopic("#1 fan club | welcome"), "#1 fan club | welcome", "no bridge footer: a leading #name is the topic");
});

test("the channel name comes from the bridge's own state, not a guess at the prefix", () => {
  // A channel name with a space or a pipe-like run still comes off exactly.
  assert.equal(ownTopic(`#off topic | anything goes\n\n${FOOT}`, ["off topic"]), "anything goes");
  // Without bridge state, the footer alone is still the bridge's — the "#name" prefix comes off by shape.
  assert.equal(ownTopic(`#general | hi\n\n${FOOT}`), "hi");
  assert.equal(ownTopic(`#general\n\n${FOOT}`), "");
});

test("roomTopic reads the topic and the bridge state from the room; nothing left → null", () => {
  assert.equal(roomTopic(room({ topic: `#general\n\n${FOOT}`, bridges: [ooye("general")] })), null);
  assert.equal(roomTopic(room({ topic: `#general | Be nice\n\n${FOOT}`, bridges: [ooye("general")] })), "Be nice");
  assert.equal(roomTopic(room({ topic: "Just our room" })), "Just our room");
  assert.equal(roomTopic(room({})), null, "no topic event");
  assert.equal(roomTopic(room({ topic: 42 })), null, "a malformed topic");
  assert.equal(roomTopic(room({ topic: "   " })), null);
  // An unlinked room: OOYE empties its bridge event and writes the channel's topic back.
  assert.equal(roomTopic(room({ topic: "a channel on Discord", bridges: [{ type: "uk.half-shot.bridge", content: {} }] })), "a channel on Discord");
  // The spec's m.bridge carries the same shape.
  assert.equal(roomTopic(room({ topic: `#lobby | Hello\n\n${FOOT}`, bridges: [{ ...ooye("lobby"), type: "m.bridge" }] })), "Hello");
});

test("RESTART: a fresh room object built from the same state reads the same line", () => {
  const state = { topic: `#general | Be nice\n\n${FOOT}`, bridges: [ooye("general")] };
  assert.equal(roomTopic(room(state)), roomTopic(room(state)));
  assert.equal(roomTopic(room(state)), "Be nice");
});

test("RETRY: when the bridge rewrites the topic (the channel's topic changed on Discord), the next read follows it", () => {
  const state: { topic: string; bridges: ReturnType<typeof ooye>[] } = { topic: `#general\n\n${FOOT}`, bridges: [ooye("general")] };
  const r = room(state);
  assert.equal(roomTopic(r), null);
  state.topic = `#general | New topic\n\n${FOOT}`;
  assert.equal(roomTopic(r), "New topic");
  state.topic = `#general\n\n${FOOT}`;
  assert.equal(roomTopic(r), null, "and back to nothing");
});
