// Made outside the site (task 85): a run's hand-made room bans and rooms not in the panel, grouped per
// account, and the owner's decisions folded from the mod log — the chosen VALUE per room, the newest
// wins, and a Keep holds for the ban it was made on only. Shapes are the reconciler's (a prod run,
// ids made up).
import test from "node:test";
import assert from "node:assert/strict";
import {
  adoptRoomsOf, banReason, foldDecisions, liftBansOf, outsideEntries, outsideView, type DecisionRow,
} from "./outsideChanges.ts";

const S = "example.test";
const R = (x: string) => `!${x}:${S}`;
const ghostA = `@_bridge_fixer:${S}`, ghostB = `@puppet_1:${S}`;
const ban = (userId: string, room: string, label: string, eventId?: string) =>
  ({ kind: "ban", said: `${userId} is banned from ${label}, but not by the site: left as it is`, label, roomId: R(room), userId, ...(eventId ? { eventId } : {}) });
// The newest run on prod had this shape: two rooms not in the panel (no names: labelled by their ids)
// and two accounts banned by hand across rooms (13 lines).
const drift = [
  { op: "warn", code: "not_in_panel", roomId: R("strayA"), label: R("strayA"), message: "x" },
  { op: "warn", code: "not_in_panel", roomId: R("strayB"), label: R("strayB"), message: "x" },
  ban(ghostA, "hub", "the community", "$a-hub"), ban(ghostB, "hub", "the community", "$b-hub"),
  ban(ghostA, "content", "#Content", "$a-content"), ban(ghostB, "content", "#Content", "$b-content"),
  ban(ghostB, "general", "#General", "$b-general"), ban(ghostB, "politics", "#Politics", "$b-politics"),
  ban(ghostB, "tech", "#Tech", "$b-tech"), ban(ghostA, "good", "#Good Chat", "$a-good"), ban(ghostB, "good", "#Good Chat", "$b-good"),
  ban(ghostA, "bad", "#Bad Chat", "$a-bad"), ban(ghostB, "bad", "#Bad Chat", "$b-bad"),
  ban(ghostA, "mental", "#Mental", "$a-mental"), ban(ghostB, "mental", "#Mental", "$b-mental"),
  // Not of the two kinds: a put-back left as it is, another warn, junk.
  { op: "setTopic", putBack: true, roomId: R("general"), label: "#General" }, { op: "warn", code: "cannot_read", roomId: R("x") }, null, "x",
  { kind: "ban", op: "unban", roomId: R("tech"), userId: ghostA }, { kind: "ban", roomId: "not a room", userId: ghostA },
];
const rows = (...r: [string, string, string | null][]): DecisionRow[] => r.map(([action, target_id, reason], i) => ({ id: i + 1, action, target_id, reason }));

test("the run's entries: 13 hand-made bans and 2 rooms, nothing else", () => {
  const e = outsideEntries(drift);
  assert.equal(e.bans.length, 13);
  assert.deepEqual(e.rooms.map((r) => r.roomId), [R("strayA"), R("strayB")]);
  assert.equal(e.bans.find((b) => b.userId === ghostA && b.roomId === R("good"))?.eventId, "$a-good");
  assert.deepEqual(outsideEntries(null), { bans: [], rooms: [] });
});

test("open: bans grouped per account with the rooms inside, one entry per account — and the counts the Doctor reads", () => {
  const v = outsideView(outsideEntries(drift), foldDecisions([]));
  assert.deepEqual(v.open.bans.map((g) => [g.userId, g.rooms.length]), [[ghostA, 5], [ghostB, 8]]);
  assert.deepEqual(v.open.bans[0]!.rooms.map((r) => r.label), ["the community", "#Content", "#Good Chat", "#Bad Chat", "#Mental"]);
  assert.deepEqual(v.counts, { banAccounts: 2, banRooms: 13, rooms: 2 });
});

test("Keep holds for the ban it was made on: the same event stays decided, a ban lifted and placed again is reported again", () => {
  const e = outsideEntries(drift);
  const kept = e.bans.filter((b) => b.userId === ghostA).map((b) => ["community_ban_kept", ghostA, banReason("kept", b)] as [string, string, string]);
  let v = outsideView(e, foldDecisions(rows(...kept)));
  assert.deepEqual(v.open.bans.map((g) => g.userId), [ghostB]);
  assert.deepEqual(v.decided.kept.map((g) => [g.userId, g.rooms.length]), [[ghostA, 5]]);
  assert.deepEqual(v.counts, { banAccounts: 1, banRooms: 8, rooms: 2 });
  // The ban in #Good Chat was lifted and placed again: a new event, open again.
  const again = outsideEntries(drift.map((d) => (d && typeof d === "object" && "userId" in d && d.userId === ghostA && d.roomId === R("good") ? { ...d, eventId: "$a-good-2" } : d)));
  v = outsideView(again, foldDecisions(rows(...kept)));
  assert.deepEqual(v.open.bans.map((g) => [g.userId, g.rooms.length]), [[ghostA, 1], [ghostB, 8]]);
  assert.deepEqual(v.open.bans[0]!.rooms.map((r) => r.label), ["#Good Chat"]);
});

test("the newest decision wins; undo clears it; an Unban waits for the run and is in the feed by its event", () => {
  const e = outsideEntries(drift);
  const b = e.bans.find((x) => x.userId === ghostB && x.roomId === R("tech"))!;
  const d = foldDecisions(rows(
    ["community_ban_kept", ghostB, banReason("kept", b)],
    ["community_ban_lifted", ghostB, banReason("unban", b)],
    ["community_room_left_out", R("strayA"), "left out"],
    ["community_room_adopted", R("strayB"), "adopt"],
    ["community_room_left_out", R("strayB"), "left out"],
    ["community_decision_undone", R("strayB"), "undo"],
    ["community_room_adopted", R("strayB"), "adopt"],
  ));
  const v = outsideView(e, d);
  assert.deepEqual(v.decided.unbanning.map((g) => [g.userId, g.rooms.map((r) => r.roomId)]), [[ghostB, [R("tech")]]]);
  assert.deepEqual(v.decided.leftOut.map((r) => r.roomId), [R("strayA")]);
  assert.deepEqual(v.decided.adopting.map((r) => r.roomId), [R("strayB")]);
  assert.deepEqual(v.open.rooms, [], "both rooms decided");
  assert.deepEqual(liftBansOf(d), [{ roomId: R("tech"), userId: ghostB, eventId: "$b-tech" }]);
  assert.deepEqual(adoptRoomsOf(d), [R("strayB")]);
  // Rows out of order are read in insertion order (id), never by position.
  assert.deepEqual(foldDecisions([...rows(["community_room_left_out", R("q"), "a"], ["community_decision_undone", R("q"), "b"])].reverse()).rooms.size, 0);
});

test("a decision without an event (a reader older than the event ids) matches only an entry without one, and is never an Unban in the feed", () => {
  const old = outsideEntries([{ kind: "ban", roomId: R("tech"), userId: ghostA, label: "#Tech" }]);
  const d = foldDecisions(rows(["community_ban_lifted", ghostA, banReason("unban", old.bans[0]!)]));
  assert.equal(outsideView(old, d).decided.unbanning.length, 1);
  assert.equal(outsideView(old, foldDecisions([])).open.bans[0]!.liftable, false, "no event: no Unban offered");
  assert.equal(outsideView(outsideEntries(drift), foldDecisions([])).open.bans.every((g) => g.liftable), true);
  assert.deepEqual(liftBansOf(d), [], "never lifted without the event that says which ban");
  assert.equal(outsideView(outsideEntries([ban(ghostA, "tech", "#Tech", "$new")]), d).open.bans.length, 1, "a ban with an event is another ban");
});

test("junk rows are no decision: a wrong target, a reason without the room and event, an unknown action", () => {
  const d = foldDecisions(rows(["community_ban_kept", "not-a-user", `x · ${R("a")} · $e`], ["community_ban_kept", ghostA, "kept, no tail"],
    ["community_room_left_out", "@not-a-room:x", "x"], ["ban", ghostA, `x · ${R("a")} · $e`]));
  assert.equal(d.bans.size + d.rooms.size, 0);
});
