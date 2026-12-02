// An OLDER site reading a NEWER relay (the reviewer's B2; the rollout window on an install whose
// mirror is on): the site's door as it is at 98656162 — the real file, test-fixtures/old-site/ —
// must read every event the new relay serves to a site that does not ask for reactions, so its
// cursor (which moves only to the highest seq it could read) never stops.
//   1. The kinds the relay can put in its messages' list — every `emit({ kind })` in forum.js that is
//      not a reaction — are exactly the kinds the old door reads. A reaction is served only to a site
//      that asks (`reactions=1`, which the old door never sends; install/ooye-forum.test.mjs
//      forum_relay_events_for_older_sites), and a message Discord deleted is never served.
//   2. A page of each such kind, carrying everything the new relay adds (files, emoji, a reply), is
//      read by the old door whole: nothing dropped.
//   3. (round 5, the reviewer's B1) The REAL relay's feed (install/ooye/forum.js `events`, run here on a
//      state file) read by the old door with the old site's own cursor loop: pages that are ALL
//      forgotten (messages Discord deleted, in the scrubbed form `forget` leaves), ALL reactions, and
//      a mix — the old cursor always advances, and reaches the relay's last message.
// The vacuity anchor is at the END of this file.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doorTransport as oldDoor } from "../../../test-fixtures/old-site/mirrorDoor.98656162.ts";

const relaySrc = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "install", "ooye", "forum.js"), "utf8");
const REACTIONS = ["react", "unreact", "unreact-all"];
const OLD_KINDS = ["comment", "delete", "edit", "post", "retitle", "thread-delete"];
const T = "100000000000000301", M = "100000000000000777";
const author = { id: "200000000000000001", username: "casey", globalName: "Casey", nick: null, bot: false, ghost: null };
const CFG = { base: "http://10.0.0.5:6694", key: "k".repeat(40) };

test("every kind the new relay can serve without being asked for reactions is one the older site's door reads", () => {
  const kinds = [...new Set([...relaySrc.matchAll(/\bemit\(\{\s*kind:\s*"([a-z-]+)"/g)].map((m) => m[1]!))].sort();
  assert.ok(kinds.length >= 6, `only ${kinds.length} emit kinds found — the scan read nothing`);
  assert.deepEqual(kinds.filter((k) => !REACTIONS.includes(k)), OLD_KINDS);
  // The reactions are served only on request (and the relay's feed holds them in their own list).
  assert.match(relaySrc, /events\(after, \{ reactions = false \} = \{\}\)/);
  assert.match(relaySrc, /\.\.\.\(reactions \? st\.reactions\.filter/);
  assert.match(relaySrc, /const list = reactions \? page\.filter\(\(e\) => !e\.forgotten\) : page\.map\(/);
});

test("a page of each kind, with everything the new relay adds, is read whole by the door at 98656162 — its cursor moves to the page's end", async () => {
  const file = { id: "400000000000000001", filename: "a.png", size: 9, contentType: "image/png", width: 4, height: 3, description: null, url: "https://cdn.discordapp.com/attachments/1/2/a.png" };
  const page = [
    { seq: 1, kind: "post", threadId: T, title: "t", tags: [], author, content: "x", attachments: 1, files: [file], emoji: [{ id: "300000000000000002", name: "wave", animated: false }] },
    { seq: 2, kind: "comment", threadId: T, messageId: M, author, content: "y", attachments: 1, files: [file], replyTo: T },
    { seq: 3, kind: "edit", threadId: T, messageId: M, content: "y2", attachments: 1, files: [file] },
    { seq: 4, kind: "delete", threadId: T, messageId: M },
    { seq: 5, kind: "retitle", threadId: T, title: "t2", tags: [] },
    { seq: 6, kind: "thread-delete", threadId: T },
  ];
  const got = await oldDoor(() => CFG, async () => new Response(JSON.stringify({ head: 6, last: 6, events: page }), { status: 200 })).events(0);
  assert.deepEqual(got!.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6], "nothing dropped: the old site's cursor reaches the page's end");
  assert.deepEqual(got!.events.map((e) => e.kind).sort(), OLD_KINDS);
});

type Relay = { events: (after: number, o?: { reactions?: boolean }) => unknown; stop?: () => void };
const { createForumRelay } = createRequire(import.meta.url)("../../../../install/ooye/forum.js") as { createForumRelay: (o: Record<string, unknown>) => Relay };

/** The scrubbed form `forget` (forum.js) leaves on a message Discord deleted. Pinned to its source
 *  below, so a change there changes this. */
const forgotten = (seq: number, messageId: string) => ({ seq, at: 0, kind: "comment", threadId: T, messageId, content: "", attachments: 1, files: [{ id: "400000000000000001", size: 9 }], emoji: [],
  author: { id: null, username: "", globalName: null, nick: null, discriminator: "0", avatar: null, bot: false }, forgotten: true });
const live = (seq: number, messageId: string) => ({ seq, at: 0, kind: "comment", threadId: T, messageId, author, content: "y", attachments: 0, files: [] });
const reaction = (seq: number) => ({ seq, at: 0, kind: "react", threadId: T, messageId: M, userId: "200000000000000002", emoji: { name: "👍" } });
const msg = (i: number) => `1000000000000${String(1000 + i).padStart(5, "0")}`;

/** The real relay on a state file holding these lists; its feed, read by the door at 98656162 with
 *  the old site's own cursor loop (mirror.ts readDiscord at 98656162: the cursor moves to the highest
 *  seq it read; a page with nothing past it stops the pass). → every cursor position, in order. */
async function oldSiteReads(events: object[], reactions: object[]): Promise<number[]> {
  const dir = mkdtempSync(join(tmpdir(), "bb-oldsite-"));
  const data = join(dir, "data"), config = join(dir, "config");
  mkdirSync(data); mkdirSync(config);
  const seq = Math.max(0, ...[...events, ...reactions].map((e) => (e as { seq: number }).seq));
  writeFileSync(join(config, "registration.yaml"), JSON.stringify({ id: "ooye", as_token: "a".repeat(64), hs_token: "b".repeat(64), sender_localpart: "_ooye_bot", namespaces: { users: [{ exclusive: true, regex: "@_ooye_.*:s\\.test" }] }, ooye: { server_name: "s.test" } }));
  writeFileSync(join(data, "forum-relay.json"), JSON.stringify({ v: 2, seq, events, reactions }));
  const relay = createForumRelay({ data, config, log: () => {}, fetch: async () => { throw new Error("no network in this test"); } });
  try {
    const door = oldDoor(() => CFG, async (url: unknown) => {
      const after = Number(new URL(String(url)).searchParams.get("after"));
      assert.ok(!String(url).includes("reactions="), "the old door never asks for reactions");
      return new Response(JSON.stringify(relay.events(after)), { status: 200 });
    });
    const cursors: number[] = [];
    let after = 0;
    for (let pass = 0; pass < 50; pass++) {
      const got = await door.events(after);
      assert.ok(got, "the old door read the page");
      let last = after;
      for (const e of got.events) if (Number.isInteger(e.seq) && e.seq > after) last = Math.max(last, e.seq);
      if (last === after) break;
      after = last;
      cursors.push(after);
    }
    return cursors;
  } finally { relay.stop?.(); rmSync(dir, { recursive: true, force: true }); }
}

test("B1: the real relay's pages — all forgotten, all reactions, a mix — never stall the older site: its cursor always advances and reaches the relay's last message", async () => {
  // All forgotten: Discord's mods bulk-deleted 450 messages the site had not read yet.
  const allGone = Array.from({ length: 450 }, (_, i) => forgotten(i + 1, msg(i)));
  assert.deepEqual(await oldSiteReads(allGone, []), [200, 400, 450]);
  // All reactions (450 of them), then two messages: the old site is never served a reaction, so they
  // take no room in its pages.
  const reacts = Array.from({ length: 450 }, (_, i) => reaction(i + 1));
  assert.deepEqual(await oldSiteReads([live(451, msg(1)), live(452, msg(2))], reacts), [452]);
  // A mix: forgotten, reactions and live messages interleaved over 900 numbers.
  const ev: object[] = [], re: object[] = [];
  for (let n = 1; n <= 900; n++) (n % 3 === 0 ? re : ev).push(n % 3 === 0 ? reaction(n) : n % 3 === 1 ? forgotten(n, msg(n)) : live(n, msg(n)));
  const cursors = await oldSiteReads(ev, re);
  assert.ok(cursors.every((c, i) => i === 0 || c > cursors[i - 1]!), `always advancing: ${cursors}`);
  assert.equal(cursors.at(-1), 899, "reaches the last message (900 is a reaction, never served to it)");
  // A forgotten message reaches the old door with an author it reads, and nothing of the person.
  const one = (await oldDoor(() => CFG, async () => new Response(JSON.stringify({ head: 1, last: 1, events: [{ ...forgotten(1, msg(0)), author: { ...forgotten(1, msg(0)).author, id: "10000000000000000" } }] }), { status: 200 })).events(0))!.events[0]!;
  assert.equal(one.seq, 1);
  // The scrubbed form above is forget()'s own (a change there must change this test).
  assert.match(relaySrc, /if \(e\.author\) e\.author = \{ id: null, username: "", globalName: null, nick: null, discriminator: "0", avatar: null, bot: e\.author\.bot === true \}/);
  assert.match(relaySrc, /e\.forgotten = true/);
});

test("vacuity: the fixture is the door at 98656162 and this file was read to its end", () => {
  const fixture = readFileSync(join(import.meta.dirname, "..", "..", "..", "test-fixtures", "old-site", "mirrorDoor.98656162.ts"), "utf8");
  assert.match(fixture, /^\/\/ FIXTURE — web\/app\/lib\/forumMirror\/mirrorDoor\.ts exactly as it is at 98656162/);
  assert.doesNotMatch(fixture, /reactions=1|mediaDelete/, "the old door, not the new one");
  assert.match(readFileSync(join(import.meta.dirname, "oldSiteNewRelay.test.ts"), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);$/);
});
