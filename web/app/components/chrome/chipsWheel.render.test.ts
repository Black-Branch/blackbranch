// Ticket of 2026-12-09, emote pickers "not able to scroll through the list". The emote grid scrolled
// in every browser, size and input tried; the list that did NOT was the picker's provider row
// (All · 7TV · BTTV · Twitch · FFZ · Mine). It scrolls sideways with its scrollbar hidden, and a
// plain mouse wheel is vertical, so on a desktop with a mouse the chips past the edge (Mine, the
// viewer's own Twitch emotes) could not be reached at all: 357 px of chips in a 278 px row, wheel
// moved it 0 px in Chromium and in Firefox (measured in real browsers, 2026-12-10).
//
// The real Chips, mounted. jsdom has no layout, so the row's overflow is stubbed with those
// measured numbers; the pixel proof is the harness run in real browsers.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/chrome/chipsWheel.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const { Chips } = await import("./Chips.tsx");
const { createRoot } = await import("react-dom/client");

const ITEMS = ["All", "7TV", "BTTV", "Twitch", "FFZ", "Mine"].map((label) => ({ key: label.toLowerCase(), label }));

function mount() {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(Chips, { items: ITEMS, value: "all", onChange: () => {}, label: "Emote providers" })));
  const row = host.querySelector(".chrome-chips") as HTMLElement;
  // The measured overflow: 357 px of chips in a 278 px row.
  let left = 0;
  Object.defineProperty(row, "scrollWidth", { configurable: true, get: () => 357 });
  Object.defineProperty(row, "clientWidth", { configurable: true, get: () => 278 });
  Object.defineProperty(row, "scrollLeft", { configurable: true, get: () => left, set: (v: number) => { left = v; } });
  return { row, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

function wheel(el: Element, init: WheelEventInit) {
  const e = new dom.window.WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(e);
  return e;
}

test("a plain mouse wheel over the provider row moves it sideways, to the last chip and no further", () => {
  const m = mount();
  const down = wheel(m.row.querySelector(".chrome-tab")!, { deltaY: 53 });
  assert.equal(m.row.scrollLeft, 53, "one notch down moves the row toward Mine");
  assert.equal(down.defaultPrevented, true, "the notch is the row's, not the page's as well");
  wheel(m.row, { deltaY: 400 });
  assert.equal(m.row.scrollLeft, 79, "stops with the last chip in view");
  const back = wheel(m.row, { deltaY: -500 });
  assert.equal(m.row.scrollLeft, 0, "a notch up goes back to All");
  assert.equal(back.defaultPrevented, true);
  m.unmount();
});

test("at the end of the row, and for a sideways or zoom gesture, the browser keeps the wheel", () => {
  const m = mount();
  const atStart = wheel(m.row, { deltaY: -60 });
  assert.equal(atStart.defaultPrevented, false, "already at All: the notch goes on to the page");
  const sideways = wheel(m.row, { deltaX: 40, deltaY: 5 });
  assert.equal(sideways.defaultPrevented, false, "a trackpad's sideways swipe is the browser's own scroll");
  assert.equal(m.row.scrollLeft, 0);
  const zoom = wheel(m.row, { deltaY: 60, ctrlKey: true });
  assert.equal(zoom.defaultPrevented, false, "ctrl + wheel stays the page zoom");
  assert.equal(m.row.scrollLeft, 0);
  m.unmount();
});

test("a wheel in lines (Firefox's mouse) moves the row by lines, not by one pixel", () => {
  const m = mount();
  wheel(m.row, { deltaY: 3, deltaMode: 1 });
  assert.ok(m.row.scrollLeft >= 40, `three lines moved ${m.row.scrollLeft} px`);
  m.unmount();
});

test("a row that fits leaves the wheel alone", () => {
  const m = mount();
  Object.defineProperty(m.row, "scrollWidth", { configurable: true, get: () => 278 });
  const e = wheel(m.row, { deltaY: 53 });
  assert.equal(e.defaultPrevented, false);
  assert.equal(m.row.scrollLeft, 0);
  m.unmount();
});
