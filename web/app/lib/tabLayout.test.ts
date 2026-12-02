import { test } from "node:test";
import assert from "node:assert";
import {
  defaultLayout, readLayout, writeLayout, placeTab, nudgeTab, armIn, closeIn, groupOf, shownIn,
  unarmedIn, armOnceIn, canPlace, isFixedTab, tabLabel, type TabLayout,
} from "./tabLayout.ts";

const ALL_READY = { home: true, forums: true, news: true, vods: true, stream: true };

test("the default layout is today's rows: the dock's five, the chat pair, the phone's Home · Live · Matrix · News · Stream", () => {
  assert.deepStrictEqual(defaultLayout(), {
    under: ["home", "forums", "news", "vods", "stream"],
    side: ["live", "matrix"],
    phone: ["home", "live", "matrix", "news", "stream"],
  });
});

test("a stored layout from before this change: the old armed lists draw exactly the rows they drew (registry order, Home first)", () => {
  // The old rows drew in REGISTRY order whatever order the list was armed in.
  const l = readLayout(null, '["vods","home","news"]', '["stream","news"]');
  assert.deepStrictEqual(l.under, ["home", "news", "vods"]);
  assert.deepStrictEqual(l.side, ["live", "matrix"]);
  assert.deepStrictEqual(l.phone, ["home", "live", "matrix", "news", "stream"], "Home was pinned back in front, the rest after the pair");
  assert.deepStrictEqual(readLayout(null, null, null), defaultLayout(), "nothing stored at all → the default");
  assert.deepStrictEqual(readLayout(null, "[]", "[]").under, ["home"], "an emptied old list keeps only the pinned Home");
});

test("an unreadable or unversioned layout falls back to the old lists", () => {
  for (const raw of ["{", "[]", '{"under":["news"]}', '{"v":2,"under":[]}', "null"]) {
    assert.deepStrictEqual(readLayout(raw, '["news"]', null).under, ["home", "news"], raw);
  }
});

test("an unknown or removed tab id in stored state drops; a duplicate keeps its first place; a missing fixed tab comes back", () => {
  const l = readLayout(JSON.stringify({ v: 1, under: ["radio", "news", 7, "news"], side: ["news", "forums"], phone: ["terminal", "vods"] }), null, null);
  assert.deepStrictEqual(l.under, ["home", "news"], "radio and 7 dropped; Home back at its default place");
  assert.deepStrictEqual(l.side, ["live", "matrix", "forums"], "news already sat under the video; the chat pair back in front");
  assert.deepStrictEqual(l.phone, ["home", "live", "matrix", "vods"]);
});

test("the chat pair cannot be stored under the video on a computer (it returns to the side panel)", () => {
  const l = readLayout(JSON.stringify({ v: 1, under: ["live", "home"], side: ["matrix"], phone: [] }), null, null);
  assert.deepStrictEqual(l.under, ["home"]);
  assert.deepStrictEqual(l.side, ["live", "matrix"]);
  assert.equal(canPlace("live", "under"), false);
  assert.equal(canPlace("forums", "side"), true);
  assert.equal(canPlace("matrix", "phone"), true);
});

test("move a page tab to the side panel and back", () => {
  const d = defaultLayout();
  const toSide = placeTab(d, "forums", "side", null);
  assert.deepStrictEqual(toSide.under, ["home", "news", "vods", "stream"]);
  assert.deepStrictEqual(toSide.side, ["live", "matrix", "forums"]);
  assert.equal(groupOf(toSide, "forums", "desk"), "side");
  const back = placeTab(toSide, "forums", "under", "news");
  assert.deepStrictEqual(back.under, ["home", "forums", "news", "vods", "stream"]);
  assert.deepStrictEqual(back.side, ["live", "matrix"]);
  assert.deepStrictEqual(back.phone, d.phone, "the phone row never moves with the computer's");
  assert.deepStrictEqual(d, defaultLayout(), "the input is not mutated");
});

test("Home moves too (pinned means never closed, not never moved)", () => {
  const l = placeTab(defaultLayout(), "home", "side", "live");
  assert.deepStrictEqual(l.side, ["home", "live", "matrix"]);
  assert.ok(!l.under.includes("home"));
});

test("re-order inside a group: before a key, at the end, and onto itself", () => {
  const d = defaultLayout();
  assert.deepStrictEqual(placeTab(d, "vods", "under", "home").under, ["vods", "home", "forums", "news", "stream"]);
  assert.deepStrictEqual(placeTab(d, "home", "under", null).under, ["forums", "news", "vods", "stream", "home"]);
  assert.deepStrictEqual(placeTab(d, "news", "under", "news").under, d.under, "dropped on itself: nothing moves");
  assert.deepStrictEqual(placeTab(d, "matrix", "side", "live").side, ["matrix", "live"]);
  assert.deepStrictEqual(placeTab(d, "matrix", "phone", "home").phone, ["matrix", "home", "live", "news", "stream"]);
});

test("a refused placement changes nothing", () => {
  const d = defaultLayout();
  assert.deepStrictEqual(placeTab(d, "live", "under", null), d);
});

test("move left / right steps over the tabs the row SHOWS, and stops at either end", () => {
  const d = defaultLayout();
  // VODs is not shown (no VODs yet): Stream's left step lands before News, not before the hidden VODs.
  const shown = ["home", "forums", "news", "stream"] as const;
  assert.deepStrictEqual(nudgeTab(d, "stream", -1, "under", shown).under, ["home", "forums", "stream", "news", "vods"]);
  assert.deepStrictEqual(nudgeTab(d, "home", 1, "under", shown).under, ["forums", "home", "news", "vods", "stream"]);
  assert.deepStrictEqual(nudgeTab(d, "news", 1, "under", shown).under, ["home", "forums", "vods", "stream", "news"]);
  assert.deepStrictEqual(nudgeTab(d, "home", -1, "under", shown), d, "first tab: no step left");
  assert.deepStrictEqual(nudgeTab(d, "stream", 1, "under", shown), d, "last tab: no step right");
  assert.deepStrictEqual(nudgeTab(d, "live", 1, "phone", d.phone).phone, ["home", "matrix", "live", "news", "stream"]);
});

test("arm, close, and the fixed tabs", () => {
  const empty = readLayout(null, "[]", "[]");
  assert.deepStrictEqual(armIn(empty, "news", "side").side, ["live", "matrix", "news"]);
  assert.deepStrictEqual(armIn(defaultLayout(), "news", "side").side, ["live", "matrix"], "already armed under the video: arming does not duplicate");
  const closed = closeIn(defaultLayout(), "news", "desk");
  assert.ok(!closed.under.includes("news"));
  assert.ok(closed.phone.includes("news"), "closing on the computer leaves the phone row alone");
  for (const k of ["home", "live", "matrix"] as const) {
    assert.equal(isFixedTab(k), true);
    assert.deepStrictEqual(closeIn(defaultLayout(), k, "desk"), defaultLayout(), `${k} cannot be closed`);
  }
  assert.equal(isFixedTab("forums"), false);
});

test("an emptied group: every tab moved away, and its + still offers what is not armed", () => {
  let l: TabLayout = readLayout(null, '["home","news"]', null);
  l = placeTab(l, "home", "side", null);
  l = placeTab(l, "news", "side", null);
  assert.deepStrictEqual(l.under, []);
  assert.deepStrictEqual(shownIn(l, "under", ALL_READY), []);
  assert.deepStrictEqual(unarmedIn(l, "desk", ALL_READY).map((t) => t.key), ["forums", "vods", "stream"]);
});

test("shownIn keeps the person's order and drops what is not ready; the chat pair is always ready", () => {
  const l = placeTab(defaultLayout(), "vods", "side", "live");
  const ready = { ...ALL_READY, vods: false, stream: false };
  assert.deepStrictEqual(shownIn(l, "side", ready), ["live", "matrix"]);
  assert.deepStrictEqual(shownIn(l, "under", ready), ["home", "forums", "news"]);
  assert.deepStrictEqual(unarmedIn(l, "desk", ready), [], "VODs is armed (just not ready), Stream not ready: nothing to offer");
});

test("the one-time arm: once per scope, only on a device that had a layout, never over the flag", () => {
  const l = readLayout(null, '["home","news"]', '["news"]');
  assert.deepStrictEqual(armOnceIn(l, true, null, "desk", "forums")?.under, ["home", "news", "forums"]);
  assert.deepStrictEqual(armOnceIn(l, true, null, "phone", "stream")?.phone, ["home", "live", "matrix", "news", "stream"]);
  assert.equal(armOnceIn(l, true, "1", "desk", "forums"), null, "flag set");
  assert.equal(armOnceIn(l, false, null, "desk", "forums"), null, "fresh device: the default carries it");
  const inSide = placeTab(l, "forums", "side", null);
  assert.equal(armOnceIn(inSide, true, null, "desk", "forums"), null, "armed in the side panel already counts");
});

test("restart: a written layout reads back identical (what a reload sees)", () => {
  let l = defaultLayout();
  l = placeTab(l, "forums", "side", "matrix");
  l = nudgeTab(l, "stream", -1, "under", l.under);
  l = placeTab(l, "news", "phone", "home");
  const raw = writeLayout(l);
  assert.deepStrictEqual(readLayout(raw, '["vods"]', '["vods"]'), l, "the v1 layout wins over the old lists");
  assert.deepStrictEqual(readLayout(writeLayout(readLayout(raw, null, null)), null, null), l, "and is stable over a second round");
});

test("retry: repeating a move, an arm or a close changes nothing more", () => {
  const once = placeTab(defaultLayout(), "forums", "side", null);
  assert.deepStrictEqual(placeTab(once, "forums", "side", null), once);
  const armed = armIn(once, "forums", "under");
  assert.deepStrictEqual(armed, once, "arming a tab the computer already holds does not pull it across");
  const closed = closeIn(once, "forums", "desk");
  assert.deepStrictEqual(closeIn(closed, "forums", "desk"), closed);
});

test("labels", () => {
  assert.equal(tabLabel("live"), "Live");
  assert.equal(tabLabel("matrix"), "Community");
  assert.equal(tabLabel("vods"), "VODs");
});
