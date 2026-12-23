// The video's bottom edge sets the VIDEO's height (useVideoHeight). The real hook, mounted in the
// column's shape (testVideoColumn.ts), with real pointer events on the handle and a ResizeObserver
// the test drives. Owner's observations, 2026-12-11: a drag that started from a stored number, not
// from the edge, moved nothing for its first 179 px; a stored height capped the video until the
// next drag, through every later change of width; a press on a tab under the invisible handle
// stored a few pixels.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/videoHeight.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import "./testTsx.ts";

// The column's observer: the test reports its width.
const observers: Array<(w: number) => void> = [];
class DrivenObserver {
  private cb: (e: { contentRect: { width: number } }[]) => void;
  constructor(cb: (e: { contentRect: { width: number } }[]) => void) { this.cb = cb; }
  observe() { observers.push((w) => this.cb([{ contentRect: { width: w } }])); }
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = DrivenObserver;
(dom.window as unknown as { ResizeObserver: unknown }).ResizeObserver = DrivenObserver;

const { createRoot } = await import("react-dom/client");
const { VideoColumn, videoColumnParts } = await import("./testVideoColumn.ts");
const { NEAR_CLICK_PX } = await import("./useVideoHeight.ts");

const e = React.createElement;
const ls = () => dom.window.localStorage;

async function mount(areaH = 500) {
  observers.length = 0;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(e(VideoColumn)); });
  const parts = videoColumnParts(host, { areaH });
  const pref = () => { const v = parts.col.style.getPropertyValue("--video-pref-h"); return v ? parseFloat(v) : null; };
  const width = (w: number) => act(async () => { for (const o of observers) o(w); });
  const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  return { ...parts, pref, width, unmount };
}
const pointer = (el: HTMLElement, type: string, y: number) => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent(type, { pointerId: 1, button: 0, clientX: 500, clientY: y, pointerType: "mouse", bubbles: true }));
});
async function drag(el: HTMLElement, dy: number) {
  await pointer(el, "pointerdown", 600);
  for (let i = 1; i <= 4; i++) await pointer(el, "pointermove", 600 + (dy * i) / 4);
  await pointer(el, "pointerup", 600 + dy);
}

test("the drag starts where the edge is: every pixel moves it, and the old ceiling is dropped on load", async () => {
  resetStorage();
  ls().setItem("feed_manual_h", "100");
  const m = await mount(500);
  try {
    assert.equal(ls().getItem("feed_manual_h"), null, "the old stored ceiling is gone");
    assert.equal(m.pref(), null, "and nothing caps the video");
    await pointer(m.handle, "pointerdown", 600);
    await pointer(m.handle, "pointermove", 590);
    assert.equal(m.pref(), 490, "10 px up is 10 px off the video at once (no dead zone)");
    await pointer(m.handle, "pointerup", 590);
    assert.equal(ls().getItem("video_h"), "490", "the video's height is what is stored");
  } finally { await m.unmount(); }
});

test("the height lasts through a reload and a change of height alone", async () => {
  resetStorage();
  ls().setItem("video_h", "400");
  const m = await mount(400);
  try {
    assert.equal(m.pref(), 400, "restored on load");
    await m.width(1084);
    await m.width(1084); // the window grew taller: same width
    assert.equal(m.pref(), 400);
    assert.equal(ls().getItem("video_h"), "400");
  } finally { await m.unmount(); }
});

test("a change of width (side panel's edge, window width) fits the video to the width again", async () => {
  resetStorage();
  ls().setItem("video_h", "400");
  const m = await mount(400);
  try {
    await m.width(1084); // the width the page opened at
    await m.width(1062); // the side panel widened by 22
    assert.equal(m.pref(), null, "no height kept: the video fits the width");
    assert.equal(ls().getItem("video_h"), null, "and nothing comes back on the next load");
    // A new drag sets one again, and the next width change clears that one too.
    await drag(m.handle, -60);
    assert.equal(ls().getItem("video_h"), "340");
    await m.width(1100);
    assert.equal(m.pref(), null);
  } finally { await m.unmount(); }
});

test("a press that barely moves (a click on a tab under the handle) stores nothing and keeps what was there", async () => {
  resetStorage();
  const m = await mount(500);
  try {
    await drag(m.handle, -(NEAR_CLICK_PX - 1));
    assert.equal(ls().getItem("video_h"), null, "nothing stored");
    assert.equal(m.pref(), null, "the video is back at its fit");
    await drag(m.handle, -100);
    assert.equal(ls().getItem("video_h"), "400", "vacuity: a real drag stores");
    await drag(m.handle, 3);
    assert.equal(ls().getItem("video_h"), "400", "a near-click keeps the height set before");
    assert.equal(m.pref(), 400);
  } finally { await m.unmount(); }
});

test("dragging the edge down to the full fit drops the height: nothing kept to separate the lines later", async () => {
  resetStorage();
  ls().setItem("video_h", "400");
  // The area 400 tall, 200 px free under the panel (800 - 400 - 100), 1600 wide: the fit is 600.
  const m = await mount(400);
  try {
    await drag(m.handle, 400);
    assert.equal(m.pref(), null, "at the fit, no height is kept");
    assert.equal(ls().getItem("video_h"), null);
  } finally { await m.unmount(); }
});
