// The one tab layout, as both hosts read it: a deep link to a tab is claimed by
// the host whose row holds it (a tab moved to the other row takes its links
// with it), and two hosts writing in one commit do not lose each other's write.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, mountHook, resetStorage } from "./testDom.ts";
// Registers the resolver for the hooks' extensionless imports (testTsx.ts says why).
import "./testTsx.ts";
import { placeTab, defaultLayout, writeLayout, readLayout } from "./tabLayout.ts";

const { tabHostFor, useTabLayout, useResetTabLayout } = await import("./useTabLayout.ts");

let narrow = false;
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
  matches: q.includes("max-width") ? narrow : false, media: q,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
});

test("deep links follow the tab: the row under the video by default, the side panel once the tab moved there, the chat bar on a phone", () => {
  resetStorage();
  narrow = false;
  assert.equal(tabHostFor("forums"), "dock", "default: Forums lives under the video");
  assert.equal(tabHostFor("vods"), "dock");
  localStorage.setItem("tab_layout", writeLayout(placeTab(defaultLayout(), "forums", "side", null)));
  assert.equal(tabHostFor("forums"), "chat", "moved to the side panel: its links go there");
  assert.equal(tabHostFor("news"), "dock", "the others stay");
  localStorage.setItem("tab_layout", writeLayout(readLayout(null, '["home"]', null)));
  assert.equal(tabHostFor("stream"), "dock", "a tab armed nowhere: the row under the video arms it");
  narrow = true;
  assert.equal(tabHostFor("forums"), "chat", "a phone has one bar");
});

test("an old device's armed lists are what both hosts read until the first move", async () => {
  resetStorage();
  localStorage.setItem("dock_armed", '["vods","home"]');
  const h = await mountHook(() => useTabLayout());
  assert.deepEqual(h.current.layout.under, ["home", "vods"], "the old row, in the order it was drawn");
  assert.equal(h.current.hadStored, true);
  await h.act(() => h.current.update((l) => placeTab(l, "vods", "side", null)));
  assert.deepEqual(h.current.layout.under, ["home"]);
  assert.deepEqual(h.current.layout.side, ["live", "matrix", "vods"]);
  assert.ok(localStorage.getItem("tab_layout"), "the move wrote the v1 layout");
  await h.unmount();
});

test("retry: two writes in a row each build on the stored layout, not on a stale render's copy", async () => {
  resetStorage();
  const a = await mountHook(() => useTabLayout());
  const b = await mountHook(() => useTabLayout());
  await a.act(() => {
    a.current.update((l) => placeTab(l, "forums", "side", null));
    b.current.update((l) => placeTab(l, "news", "side", null)); // b's render has not seen a's write
  });
  assert.deepEqual(b.current.layout.side, ["live", "matrix", "forums", "news"], "neither write was lost");
  assert.deepEqual(a.current.layout.side, b.current.layout.side, "both hosts see the same layout");
  await a.unmount(); await b.unmount();
});

test("restart: Reset tab layout puts every tab back, and a fresh mount reads it", async () => {
  resetStorage();
  localStorage.setItem("tab_layout", writeLayout(placeTab(placeTab(defaultLayout(), "home", "side", null), "news", "phone", "home")));
  const r = await mountHook(() => useResetTabLayout());
  await r.act(() => r.current());
  await r.unmount();
  const h = await mountHook(() => useTabLayout());
  assert.deepEqual(h.current.layout, defaultLayout());
  await h.unmount();
});
