// Task 84, part 2, item A (k: "the discrepency in the order" — the Admin Panel's Community page said
// General, Politics, Tech; the channel list showed Politics, Tech, General).
//
// What it was NOT: the comparison. Every reader already compared order keys by code point (the
// panel's SQL COLLATE "C", the reconciler's sortedChildren, the channel list's sortChildren). What it
// was: the three rooms are Discord-bridged, and a bridged room's m.space.child link is the bridge's —
// the reconciler never writes its order, and the bridge (OOYE, create-room.js _syncSpaceMember)
// rewrites the link as { via } with no `order` whenever the Discord channel changes. On prod the
// panel holds General "Zz", Politics "a0", Tech "a1"; a General link with no order sorts after the
// two that have one — exactly the list k saw. So the panel's order now travels with the community
// answer (/api/community/mods `order`) and the channel list and the Forums tab sort by it, with the
// link's own order only for rooms the panel does not know. One comparison, pinned here with keys of
// mixed case and digits.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/communityOrder.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";
import { compareOrderKeys } from "./orderKeys.ts";
import { buildSpaceNode } from "./matrixRooms.ts";
import { parseCommunityAnswer } from "./communityAnswer.ts";
import { panelOrder } from "./community/desiredServer.ts";
import { byPanelOrder } from "./forumRoomOrder.ts";

type Ev = { getStateKey: () => string; getContent: () => Record<string, unknown> };
/** A space whose child links carry `order` only where given (a bridged link has none). */
function room(roomId: string, opts: { space?: boolean; children?: string[]; order?: Record<string, string> } = {}) {
  const mk = (ids: string[]): Ev[] => ids.map((id) => ({
    getStateKey: () => id,
    getContent: () => ({ via: ["site.test"], ...(opts.order?.[id] !== undefined ? { order: opts.order[id] } : {}) }),
  }));
  return {
    roomId, name: roomId.slice(1),
    getType: () => (opts.space ? "m.space" : null),
    currentState: {
      getStateEvents: (type: string, key?: string) => {
        const list = type === "m.space.child" ? mk(opts.children ?? []) : [];
        return key === undefined ? list : list.find((e) => e.getStateKey() === key) ?? null;
      },
    },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a duck-typed stand-in for the SDK's Room (matrixRooms.test.ts does the same)
  } as any;
}

test("one comparison: code point, with keys of mixed case and digits", () => {
  const keys = ["a1", "Zz", "a0", "B", "0", "b", "A9", "Z", "a"];
  const sorted = [...keys].sort(compareOrderKeys);
  assert.deepEqual(sorted, ["0", "A9", "B", "Z", "Zz", "a", "a0", "a1", "b"]);
  // The comparison a locale or case-folding sort gives is a different order: never that.
  const locale = [...keys].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: "base" }));
  assert.notDeepEqual(locale, sorted, "vacuity: a locale sort would order these differently");
  // The prod keys of the report.
  assert.deepEqual(["a1", "Zz", "a0"].sort(compareOrderKeys), ["Zz", "a0", "a1"]);
});

const ids = (node: { channels: { roomId: string }[] }) => node.channels.map((r) => r.roomId);

test("the cause: a bridged link with no order sorts after the ones with one", () => {
  const general = room("!general"), politics = room("!politics"), tech = room("!tech");
  const discord = room("!discord", { space: true, children: ["!general", "!politics", "!tech"], order: { "!politics": "a0", "!tech": "a1" } });
  assert.deepEqual(ids(buildSpaceNode(discord, [discord, general, politics, tech])), ["!politics", "!tech", "!general"], "what k saw");
});

test("the panel's order wins where it knows the room; the link's order for the rest; one comparison", () => {
  const general = room("!general"), politics = room("!politics"), tech = room("!tech"), stranger = room("!stranger");
  const discord = room("!discord", { space: true, children: ["!general", "!politics", "!tech", "!stranger"], order: { "!politics": "a0", "!tech": "a1", "!stranger": "a05" } });
  const panel = { "!general": "Zz", "!politics": "a0", "!tech": "a1" };
  const node = buildSpaceNode(discord, [discord, general, politics, tech, stranger], new Set(), panel);
  assert.deepEqual(ids(node), ["!general", "!politics", "!stranger", "!tech"], "the panel's General first (Zz < a0), a room it does not know by its own link");
  // Retry: the panel moves General to the end — the list follows; restart (a new build) gives the same.
  const moved = { ...panel, "!general": "a2" };
  assert.deepEqual(ids(buildSpaceNode(discord, [discord, general, politics, tech, stranger], new Set(), moved)), ["!politics", "!stranger", "!tech", "!general"]);
  assert.deepEqual(ids(buildSpaceNode(discord, [discord, general, politics, tech, stranger], new Set(), moved)), ["!politics", "!stranger", "!tech", "!general"]);
});

test("categories follow the panel too, and a sub-space's children are sorted with the same order", () => {
  const a = room("!a"), b = room("!b");
  const cat1 = room("!cat1", { space: true, children: ["!a"] }), cat2 = room("!cat2", { space: true, children: ["!b"] });
  const hub = room("!hub", { space: true, children: ["!cat1", "!cat2"], order: { "!cat1": "a0", "!cat2": "a1" } });
  const node = buildSpaceNode(hub, [hub, cat1, cat2, a, b], new Set(), { "!cat2": "A0", "!cat1": "a0" });
  assert.deepEqual(node.subSpaces.map((s) => s.space.roomId), ["!cat2", "!cat1"], "an upper-case key sorts before a lower-case one");
});

test("the answer carries the panel's order; junk is dropped", () => {
  const a = parseCommunityAnswer({ order: { "!a:s": "Zz", "!b:s": "a0", "nope": "a1", "!c:s": 5, "!d:s": "x".repeat(51), "!e:s": "é" } });
  assert.deepEqual(a.order, { "!a:s": "Zz", "!b:s": "a0" });
  assert.deepEqual(parseCommunityAnswer({}).order, {}, "an older server: no order, the links' own");
});

const row = (o: Record<string, unknown>) => o as never;
const PANEL = {
  spaces: [
    row({ id: 1, parentId: null, kind: "hub", matrixRoomId: "!hub", orderKey: "a0" }),
    row({ id: 2, parentId: 1, kind: "category", matrixRoomId: "!discord", orderKey: "a1" }),
    row({ id: 3, parentId: 1, kind: "category", matrixRoomId: "!staffcat", orderKey: "a2" }),
    row({ id: 4, parentId: 1, kind: "category", matrixRoomId: null, orderKey: "a3" }),
    row({ id: 5, parentId: 2, kind: "category", matrixRoomId: "!inner", orderKey: "a0" }),
  ],
  rooms: [
    row({ spaceId: 2, matrixRoomId: "!general", orderKey: "Zz", see: "everyone", published: true, archived: false }),
    row({ spaceId: 3, matrixRoomId: "!staffroom", orderKey: "a0", see: "staff", published: false, archived: false }),
    row({ spaceId: 5, matrixRoomId: "!draft", orderKey: "a0", see: "everyone", published: false, archived: false }),
    row({ spaceId: 5, matrixRoomId: "!supp", orderKey: "a1", see: "supporters", published: false, archived: false }),
    row({ spaceId: 2, matrixRoomId: "!old", orderKey: "a0", see: "everyone", published: true, archived: true }),
  ],
};

test("a member is told only what every member may see: no staff room, no unpublished room, no empty category", () => {
  const member = panelOrder(PANEL, { admin: false });
  assert.deepEqual(member, { "!general": "Zz", "!discord": "a1" });
  // Staff are members here: the answer has no per-viewer rule to copy, so a staff viewer who is not an
  // admin gets exactly a member's answer — never the staff room's id or its key.
  const text = JSON.stringify(member);
  for (const hidden of ["!staffroom", "!staffcat", "!draft", "!supp", "!inner", "!old"]) assert.ok(!text.includes(hidden), `${hidden} reached a member`);
});

test("an admin is told every live room (the whole panel), its categories, never an archived room", () => {
  assert.deepEqual(panelOrder(PANEL, { admin: true }), {
    "!general": "Zz", "!staffroom": "a0", "!draft": "a0", "!supp": "a1", "!discord": "a1", "!staffcat": "a2", "!inner": "a0",
  });
});

test("the route decides who the viewer is: the admin flag the mods answer already checks", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  assert.match(read("./community/modsAnswer.ts"), /readCommunityLadder\(deps\.db, deps\.env\(\), \{ admin: viewer\.admin \}\)/);
  assert.match(read("./community/desiredServer.ts"), /order: panelOrder\(desired, viewer\),/);
});

test("the Forums tab lists its rooms in the panel's order, unknown rooms after by name", () => {
  const rooms = [{ roomId: "!t", name: "Tech" }, { roomId: "!x", name: "Extra" }, { roomId: "!g", name: "General" }, { roomId: "!p", name: "Politics" }];
  const out = byPanelOrder(rooms, [{ matrix_room_id: "!g", order_key: "Zz" }, { matrix_room_id: "!p", order_key: "a0" }, { matrix_room_id: "!t", order_key: "a1" }]);
  assert.deepEqual(out.map((r) => r.name), ["General", "Politics", "Tech", "Extra"]);
});

test("wired: the channel list builds with the panel's order, the answer carries it, the forum route sorts by it", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  const view = read("../features/community/MatrixView.tsx");
  assert.match(view, /const panelOrder = useCommunityOrder\(\);\s*const nav = useMemo\(\(\) => buildNav\(rooms, myUserId, dmRoomIds, panelOrder\), \[rooms, myUserId, dmRoomIds, panelOrder\]\);/);
  const rooms = read("./matrixRooms.ts");
  assert.match(rooms, /order: panel\[r\.roomId\] \?\? childOrder\(space, r\.roomId\)/);
  assert.match(rooms, /return compareOrderKeys\(a\.order, b\.order\);/);
  assert.doesNotMatch(rooms, /a\.order\.localeCompare|order\)\.localeCompare/);
  assert.match(read("../api/forum/posts/route.ts"), /const rooms = byPanelOrder\(await forumReader\.rooms\(\), order\);/);
  assert.match(view, /\}\s*$/, "vacuity anchor: MatrixView.tsx read to its end");
});
