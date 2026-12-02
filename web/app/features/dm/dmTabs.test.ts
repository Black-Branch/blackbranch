// The DM tabs' model (ticket #235): add / remove / seen, the dot, folding past the max into "+N",
// the device list's storage (a reload rebuilds the same tabs), and the hold to the Matrix rooms.
// Run: node --test app/features/dm/dmTabs.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import "../../lib/testTsx.ts";

const { addTab, removeTab, seenTab, reconcileTabs, foldTabs, showsDot, parseTabs, serializeTabs, tabsKey } = await import("./dmTabs.ts");
type DmTab = import("./dmTabs.ts").DmTab;

const CASEY = "@casey:site.test";
const SAM = "@sam:site.test";

test("a new tab goes at the end; an existing one keeps its place and takes the newer time and request", () => {
  let t = addTab([], { partner: CASEY, username: "casey" }, 100);
  t = addTab(t, { partner: SAM, username: "sam", roomId: "!s", invite: true, fresh: true }, 200);
  assert.deepEqual(t.map((x) => x.partner), [CASEY, SAM]);
  const again = addTab(t, { partner: CASEY, username: "casey", fresh: true }, 300);
  assert.deepEqual(again.map((x) => x.partner), [CASEY, SAM], "casey keeps her place");
  assert.equal(again[0]!.at, 300);
  assert.equal(again[0]!.fresh, true, "a line arrived: the dot");
  assert.equal(again[1]!.invite, true);
});

test("retry: adding the same arrival twice is one tab, its dot kept until seen", () => {
  const once = addTab([], { partner: SAM, username: "sam", roomId: "!s", invite: true, fresh: true }, 1);
  const twice = addTab(once, { partner: SAM, username: "sam", roomId: "!s", invite: true }, 2);
  assert.equal(twice.length, 1);
  assert.equal(twice[0]!.fresh, true, "the second arrival does not clear the dot");
});

test("seen clears the dot (the window shows them); an answered request is a conversation", () => {
  const t = addTab([], { partner: SAM, username: "sam", roomId: "!s", invite: true, fresh: true }, 1);
  const seen = seenTab(t, SAM);
  assert.equal(seen[0]!.fresh, undefined);
  assert.equal(seen[0]!.invite, true, "still a request until answered");
  assert.equal(seenTab(seen, SAM, true)[0]!.invite, undefined);
  assert.equal(seenTab(seen, CASEY), seen, "nobody else: the same list (no re-render)");
});

test("retry: removing twice is a no-op the second time (the same list back)", () => {
  const t = addTab([], { partner: CASEY, username: "casey" }, 1);
  const once = removeTab(t, CASEY);
  assert.deepEqual(once, []);
  assert.equal(removeTab(once, CASEY), once);
});

test("the dot: setting on, not the one showing, and unseen or unread", () => {
  const t: DmTab = { partner: CASEY, username: "casey", at: 1, fresh: true };
  assert.equal(showsDot(t, { open: false, dotsOn: true, unread: 0 }), true);
  assert.equal(showsDot(t, { open: true, dotsOn: true, unread: 3 }), false, "never on the open conversation");
  assert.equal(showsDot(t, { open: false, dotsOn: false, unread: 3 }), false, "Dot for new messages off");
  assert.equal(showsDot({ ...t, fresh: undefined }, { open: false, dotsOn: true, unread: 2 }), true, "the room's unread count (after a reload)");
  assert.equal(showsDot({ ...t, fresh: undefined }, { open: false, dotsOn: true, unread: 0 }), false);
});

test("past the max, the least recently used fold into +N — never the open, pinned or dotted one", () => {
  const tabs: DmTab[] = Array.from({ length: 8 }, (_, i) => ({ partner: `@p${i}:site.test`, username: `p${i}`, at: 100 + i }));
  const all = foldTabs(tabs, { max: 8, expanded: false, keep: () => false });
  assert.equal(all.folded, 0, "they fit: nothing folds");
  const six = foldTabs(tabs, { max: 6, expanded: false, keep: () => false });
  assert.equal(six.shown.length + 1, 6, "five tabs and the +N tab: six places");
  assert.equal(six.folded, 3);
  assert.deepEqual(six.shown.map((t) => t.username), ["p3", "p4", "p5", "p6", "p7"], "the oldest fold, the order stays");
  const kept = foldTabs(tabs, { max: 6, expanded: false, keep: (t) => t.username === "p0" });
  assert.ok(kept.shown.some((t) => t.username === "p0"), "the open / pinned / dotted one stays");
  assert.equal(kept.folded, 3);
  const open = foldTabs(tabs, { max: 6, expanded: true, keep: () => false });
  assert.equal(open.shown.length, 8, "+N tapped: all of them (the strip scrolls)");
  assert.equal(open.collapsible, true);
  assert.equal(foldTabs(tabs, { max: 99, expanded: false, keep: () => false }).folded, 0, "the max is clamped to 12");
  assert.equal(foldTabs(tabs, { max: 0, expanded: false, keep: () => false }).shown.length, 1, "and to 2 at least: one tab + the +N");
});

test("restart: the device list round-trips — a reload rebuilds the same tabs, dots and requests", () => {
  const t = addTab(addTab([], { partner: CASEY, username: "casey" }, 1), { partner: SAM, username: "sam", roomId: "!s", invite: true, fresh: true }, 2);
  assert.deepEqual(parseTabs(serializeTabs(t)), t);
  assert.equal(tabsKey(CASEY), "bb_dmTabs:@casey:site.test", "per account on the device");
});

test("the stored list: anything that is not a tab is dropped", () => {
  assert.deepEqual(parseTabs(null), []);
  assert.deepEqual(parseTabs("{not json"), []);
  assert.deepEqual(parseTabs('{"a":1}'), []);
  const raw = JSON.stringify([
    { partner: "casey", username: "casey", at: 1 },
    { partner: CASEY, username: "casey", at: "1" },
    { partner: CASEY, username: "casey", at: 1, roomId: "nope", invite: "yes" },
    { partner: CASEY, username: "dup", at: 2 },
  ]);
  assert.deepEqual(parseTabs(raw), [{ partner: CASEY, username: "casey", at: 1 }]);
});

test("held to the rooms: no DM → no tab; a close newer than the tab (any device) → no tab; the window's draft stays", () => {
  const tabs: DmTab[] = [{ partner: CASEY, username: "casey", at: 100 }, { partner: SAM, username: "sam", at: 100 }];
  const has = (p: string) => p === CASEY;
  assert.deepEqual(reconcileTabs(tabs, has, {}, () => false).map((t) => t.partner), [CASEY], "sam: no room, no request");
  assert.deepEqual(reconcileTabs(tabs, () => true, { [CASEY]: 150 }, () => false).map((t) => t.partner), [SAM], "closed after the tab");
  assert.equal(reconcileTabs(tabs, () => true, { [CASEY]: 50 }, () => false), tabs, "closed before: she wrote again — kept, same list");
  assert.deepEqual(reconcileTabs(tabs, has, {}, (p) => p === SAM).map((t) => t.partner), [CASEY, SAM], "the draft in the window (no room yet)");
});
