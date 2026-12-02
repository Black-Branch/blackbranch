// The lead's look 2 (task 102): a fitted name in a host that is as wide as its content (Home's own
// card: the name, then Edit profile beside it) must be measured at its own size, not at the size a
// previous fit left it at — or once shrunk (a narrow moment while the page settles) it can never
// grow back, and the same name is drawn smaller on one load than on another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
const observers: (() => void)[] = [];
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
  cb: () => void;
  constructor(cb: () => void) { this.cb = cb; observers.push(cb); }
  observe() {}
  disconnect() {}
};
const { StyledName } = await import("./profileCardParts.tsx");
const { createRoot } = await import("react-dom/client");

test("a fitted name grows back when its host has room again (the host as wide as its content)", async () => {
  const doc = dom.window.document;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const NATURAL = 200;
  let room = 150;
  const zoomOf = (el: HTMLElement | null) => (el?.style.zoom ? parseFloat(el.style.zoom) : 1);
  const box = () => host.firstElementChild as HTMLElement | null;
  // A shrink-to-fit host: its width is its content's (zoomed), never more than the room it has.
  Object.defineProperty(host, "clientWidth", { get: () => Math.min(room, NATURAL * zoomOf(box())) });
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(StyledName, { name: "teststreamer", color: "#fff", style: null, badges: [], fit: 1 }));
  });
  Object.defineProperty(box()!, "scrollWidth", { get: () => NATURAL * zoomOf(box()) });
  await act(async () => { observers.forEach((f) => f()); });
  assert.equal(zoomOf(box()), 0.75, "vacuity: too wide for 150 px, zoomed to fit");
  room = 400;
  await act(async () => { observers.forEach((f) => f()); });
  assert.equal(zoomOf(box()), 1, "room again: the name at its own size");
  await act(async () => root.unmount());
  host.remove();
});

test("fitHeight: a name taller than its held line (a large chat text size) zooms down to fit it; without fitHeight it does not", async () => {
  const doc = dom.window.document;
  for (const fitHeight of [true, false]) {
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const zoomOf = (el: HTMLElement | null) => (el?.style.zoom ? parseFloat(el.style.zoom) : 1);
    const box = () => host.firstElementChild as HTMLElement | null;
    Object.defineProperty(host, "clientWidth", { get: () => 400 });
    Object.defineProperty(host, "clientHeight", { get: () => 30 });
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(StyledName, { name: "teststreamer", color: "#fff", style: null, badges: [], fit: 1, fitHeight }));
    });
    Object.defineProperty(box()!, "scrollWidth", { get: () => 200 * zoomOf(box()) });
    Object.defineProperty(box()!, "scrollHeight", { get: () => 60 * zoomOf(box()) });
    await act(async () => { observers.forEach((f) => f()); });
    assert.equal(zoomOf(box()), fitHeight ? 0.5 : 1, `fitHeight ${fitHeight}`);
    await act(async () => root.unmount());
    host.remove();
  }
});
