// Task 95 (k's list, item 10: "any tab drawn over another can be split, and every split has a clear
// way to unsplit"). The pure half of the general split: the stored shape and its amnesty for the old
// boolean, the registry's refusal flag, which partner the Split button picks, and what is on screen.
// The hook and the bar are driven for real in features/chat/splitAnyTab.render.test.ts.
// Run: node --test app/lib/splitPair.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  readSplit, writeSplit, shownPair, splitPartner, onScreenKeys, splitRefusal, orderPair, pairNames,
} from "./splitPair.ts";
import { SITE_TABS, type SiteTabDef } from "./tabRegistry.ts";
import type { TabKey } from "./tabLayout.ts";

const SIDE: TabKey[] = ["live", "matrix", "forums", "news"];

test("the stored shape: a pair by tab key, or apart; it reads back what it wrote", () => {
  assert.deepEqual(readSplit(writeSplit({ left: "live", right: "forums" }), null), { left: "live", right: "forums" });
  assert.equal(readSplit(writeSplit(null), null), null);
  assert.deepEqual(JSON.parse(writeSplit({ left: "home", right: "live" })), { v: 1, pair: { left: "home", right: "live" } });
  assert.deepEqual(JSON.parse(writeSplit(null)), { v: 1, pair: null });
});

const DEFAULT_PAIR = { left: "live", right: "matrix" };

test("amnesty: with no new value, the old boolean decides — joined (absent or \"1\") is Live + Community, \"0\" is apart", () => {
  assert.deepEqual(readSplit(null, null), DEFAULT_PAIR, "a fresh device joins Live + Community, as before");
  assert.deepEqual(readSplit(null, "1"), DEFAULT_PAIR);
  assert.equal(readSplit(null, "0"), null, "a person who un-joined stays apart");
  // Once the new value exists, the old one no longer speaks.
  assert.equal(readSplit(writeSplit(null), "1"), null);
  assert.deepEqual(readSplit(writeSplit({ left: "live", right: "news" }), "0"), { left: "live", right: "news" });
});

test("a stored value that is junk, names an unknown tab, or names one tab twice reads as apart", () => {
  for (const raw of ["{", "[]", "null", '{"v":2,"pair":null}', '{"v":1,"pair":{"left":"live"}}',
    '{"v":1,"pair":{"left":"live","right":"gone"}}', '{"v":1,"pair":{"left":"news","right":"news"}}']) {
    assert.equal(readSplit(raw, "1"), null, raw);
  }
});

test("a stored pair shows only while the bar shows both halves; otherwise no split, and the pair is untouched", () => {
  const p = { left: "live", right: "forums" } as const;
  assert.deepEqual(shownPair(p, SIDE), p);
  assert.equal(shownPair(p, ["live", "matrix", "news"]), null, "Forums closed or moved under the video: no split");
  assert.equal(shownPair(null, SIDE), null);
  // The bar's order decides left and right, whatever was stored.
  assert.deepEqual(shownPair({ left: "forums", right: "live" }, SIDE), { left: "live", right: "forums" });
  assert.deepEqual(orderPair("news", "matrix", SIDE), { left: "matrix", right: "news" });
});

test("the registry flag refuses a tab (with its reason); no tab carries it today", () => {
  for (const t of SITE_TABS) assert.equal(splitRefusal(t.key), null, `${t.key} is refused`);
  assert.equal(splitRefusal("live"), null);
  assert.equal(splitRefusal("matrix"), null);
  const defs: SiteTabDef[] = SITE_TABS.map((t) => (t.key === "news" ? { ...t, noSplit: "News cannot share the panel." } : t));
  assert.equal(splitRefusal("news", defs), "News cannot share the panel.");
  assert.equal(shownPair({ left: "live", right: "news" }, SIDE, defs), null, "a stored pair with a refused tab shows no split");
  assert.equal(splitPartner("news", "live", SIDE, defs), null, "a refused tab joins nothing");
  assert.equal(splitPartner("live", "news", SIDE, defs), "matrix", "a refused earlier tab is skipped");
});

test("the Split button's partner: the tab looked at before; else Live, or Community when Live is on screen", () => {
  assert.equal(splitPartner("forums", "news", SIDE), "news");
  assert.equal(splitPartner("forums", null, SIDE), "live");
  assert.equal(splitPartner("live", null, SIDE), "matrix", "a fresh panel joins Live + Community, as before");
  assert.equal(splitPartner("matrix", null, SIDE), "live");
  assert.equal(splitPartner("live", "live", SIDE), "matrix", "the same tab is never its own partner");
  assert.equal(splitPartner("live", "vods", SIDE), "matrix", "an earlier tab the bar no longer shows is skipped");
});

test("on screen: both halves while one of them is looked at; one tab otherwise", () => {
  const p = { left: "live", right: "forums" } as const;
  assert.deepEqual(onScreenKeys(p, "forums"), ["live", "forums"]);
  assert.deepEqual(onScreenKeys(p, "live"), ["live", "forums"]);
  assert.deepEqual(onScreenKeys(p, "matrix"), ["matrix"], "another tab picked while joined shows alone; the pair waits");
  assert.deepEqual(onScreenKeys(null, "news"), ["news"]);
});

test("the pair's names, in the bar's order", () => {
  assert.deepEqual(pairNames({ left: "live", right: "matrix" }), ["Live", "Community"]);
  assert.deepEqual(pairNames({ left: "home", right: "live" }), ["Home", "Live"]);
});
