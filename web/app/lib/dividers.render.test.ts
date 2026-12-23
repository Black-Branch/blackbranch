// Every pane divider ends its drag the same way (useDivider.ts). Before, four hand-written copies each
// ended differently: Community's three and the video/feed handle heard no pointercancel, the split
// pair no lost capture, all four marked the drag started before setPointerCapture (a throw left a
// hover resizing the pane with no button held), and the feed handle read movementY, which WebKit
// reports as 0 for touch. Nothing pinned a cancel inside the page divider's snap zones.
// Real modules, mounted as resizeWithoutRenders.render.test.ts mounts them; real pointer events
// dispatched on the handle, so the wiring (the handlers spread on the element) is under test too.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=4G node --test app/lib/dividers.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import "./testTsx.ts";

// The split pair learns its panel's width from a ResizeObserver: deliver 1100 px.
class WidthObserver {
  private cb: (e: { contentRect: { width: number } }[]) => void;
  constructor(cb: (e: { contentRect: { width: number } }[]) => void) { this.cb = cb; }
  observe() { this.cb([{ contentRect: { width: 1100 } }]); }
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = WidthObserver;
(dom.window as unknown as { ResizeObserver: unknown }).ResizeObserver = WidthObserver;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 0, left: 0, right: 1100, bottom: 600, width: 1100, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
};
(globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
(globalThis as unknown as { innerWidth: number }).innerWidth = 1440;
// On the base code a throwing setPointerCapture escapes the handler; keep it from ending the file.
dom.window.addEventListener("error", (e) => e.preventDefault());

const { createRoot } = await import("react-dom/client");
const { usePanelResize, CHAT_WIDTH_VAR } = await import("./usePanelResize.ts");
const { useChatSplitView } = await import("./useChatSplitView.ts");
const { usePanelLayout } = await import("../features/community/panelLayout.tsx");
const { VideoColumn, videoColumnParts } = await import("./testVideoColumn.ts");

// Every localStorage write, by key: "stored once" is counted here.
const writes: string[] = [];
const setItem = dom.window.Storage.prototype.setItem;
dom.window.Storage.prototype.setItem = function (k: string, v: string) { writes.push(k); return setItem.call(this, k, v); };

const e = React.createElement;
const px = (s: string) => { const n = parseFloat(s); return Number.isNaN(n) ? null : n; };

type Site = {
  name: string;
  key: string;
  start: number;
  /** The pointer's travel for the test drag, and the size it reaches. */
  dx: number; dy: number; reached: number;
  mount: () => Promise<{ handle: HTMLElement; size: () => number | null; unmount: () => Promise<void> }>;
};

async function render(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return {
    host,
    rerender: (next: React.ReactElement) => act(async () => { root.render(next); }),
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

const page = { snapZone: null as string | null, mode: "", applyMode: null as null | ((m: "normal" | "theatre") => void) };
function PageView() {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const r = usePanelResize({ rootRef, panelRef, narrow: false });
  React.useEffect(() => { page.snapZone = r.snapZone; page.mode = r.panelMode; page.applyMode = r.applyMode; });
  // As StreamView: the divider exists only in normal mode; theatre and a folded chat are 0 wide.
  const folded = r.panelMode === "chatFolded" || r.panelMode === "theatre";
  return e("div", { ref: rootRef, "data-root": "" },
    r.panelMode === "normal" ? e("div", { "data-handle": "", ...r.resizeHandlers }) : null,
    e("div", { ref: panelRef, "data-panel": "", style: { width: folded ? 0 : CHAT_WIDTH_VAR } }));
}
const html = () => dom.window.document.documentElement.style;

const community = { resizing: null as string | null };
function CommunityView({ side, open = true }: { side: "dir" | "mem" | "thread"; open?: boolean }) {
  const l = usePanelLayout();
  React.useEffect(() => { community.resizing = l.panelResizing; });
  const refs = { dir: [l.dirOuterRef, l.dirInnerRef], mem: [l.memOuterRef, l.memInnerRef], thread: [l.threadOuterRef, l.threadInnerRef] }[side];
  // As MatrixView: a closed side panel takes its divider with it.
  return e("div", null,
    e("div", { ref: refs[0], "data-outer": "" }, e("div", { ref: refs[1] })),
    e("div", { "data-wrap": "" }, open ? l.panelDivider(side) : null));
}

const SITES: Site[] = [
  {
    name: "page ↔ chat", key: "chatWidth", start: 320, dx: -100, dy: 0, reached: 420,
    mount: async () => {
      html().removeProperty("--chat-width");
      const m = await render(e(PageView));
      const panel = m.host.querySelector<HTMLElement>("[data-panel]")!;
      Object.defineProperty(m.host.querySelector("[data-root]")!, "clientWidth", { get: () => 1400, configurable: true });
      return {
        handle: m.host.querySelector<HTMLElement>("[data-handle]")!,
        // Mid-drag the column's own width; after the end the variable it reads again.
        size: () => px(panel.style.width) ?? px(html().getPropertyValue("--chat-width")) ?? 320,
        unmount: m.unmount,
      };
    },
  },
  {
    name: "split pair", key: "liveColWidth", start: 320, dx: 100, dy: 0, reached: 420,
    mount: async () => {
      function Aside() {
        const v = useChatSplitView(["live", "matrix"], null, () => {});
        return e("aside", { ref: v.asideRef, style: { "--live-col-set": `${v.liveColW}px` } as React.CSSProperties },
          e("div", { "data-handle": "", ...v.dividerHandlers }));
      }
      const m = await render(e(Aside));
      const aside = m.host.querySelector("aside")!;
      // The stored width the aside's drawn --live-col-w follows (LIVE_COL_W, a stylesheet clamp).
      return { handle: m.host.querySelector<HTMLElement>("[data-handle]")!, size: () => px(aside.style.getPropertyValue("--live-col-set")), unmount: m.unmount };
    },
  },
  ...([["dir", "mxDirWidth", 240, 60, 300], ["mem", "mxMemWidth", 208, -60, 268], ["thread", "mxThreadWidth", 360, -60, 420]] as const).map(
    ([side, key, start, dx, reached]): Site => ({
      name: `Community ${side}`, key, start, dx, dy: 0, reached,
      mount: async () => {
        const m = await render(e(CommunityView, { side }));
        const outer = m.host.querySelector<HTMLElement>("[data-outer]")!;
        outer.style.width = `${start}px`; // the panel's own render does this (MatrixView)
        return { handle: m.host.querySelector<HTMLElement>("[data-wrap] > div")!, size: () => px(outer.style.width), unmount: m.unmount };
      },
    })),
  {
    name: "video bottom edge", key: "video_h", start: 500, dx: 0, dy: -100, reached: 400,
    mount: async () => {
      const m = await render(e(VideoColumn));
      const { col, area } = videoColumnParts(m.host, { areaH: 500 });
      // Unset: the video's own fitted height, where the edge is.
      return { handle: m.host.querySelector<HTMLElement>("[data-handle]")!, size: () => px(col.style.getPropertyValue("--video-pref-h")) ?? area.offsetHeight, unmount: m.unmount };
    },
  },
];

/** A pointer event on the handle; a touch has no movementX/Y (WebKit reports 0). */
let pos = { x: 1000, y: 500 };
function pointer(el: HTMLElement, type: string, x = pos.x, y = pos.y, pointerType = "mouse", pointerId = 1) {
  if (pointerId === 1) pos = { x, y };
  return act(async () => {
    const ev = new dom.window.PointerEvent(type, { pointerId, button: 0, clientX: x, clientY: y, pointerType, bubbles: true });
    Object.defineProperty(ev, "movementX", { value: 0 });
    Object.defineProperty(ev, "movementY", { value: 0 });
    el.dispatchEvent(ev);
  });
}
async function dragBy(el: HTMLElement, dx: number, dy: number, steps = 5, pointerType = "mouse") {
  const from = { ...pos };
  await pointer(el, "pointerdown", from.x, from.y, pointerType);
  for (let i = 1; i <= steps; i++) await pointer(el, "pointermove", from.x + (dx * i) / steps, from.y + (dy * i) / steps, pointerType);
}
const escape = () => act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" })); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 450)); });

async function setup(site: Site, capture: () => void = () => {}) {
  resetStorage();
  pos = { x: 1000, y: 500 };
  const m = await site.mount();
  m.handle.setPointerCapture = capture;
  m.handle.hasPointerCapture = () => false;
  m.handle.releasePointerCapture = () => {};
  writes.length = 0;
  assert.equal(m.size(), site.start, `vacuity: ${site.name} starts at ${site.start}`);
  return m;
}
const stored = (key: string) => dom.window.localStorage.getItem(key);
const writesOf = (key: string) => writes.filter((k) => k === key).length;

for (const site of SITES) {
  test(`${site.name}: a pointercancel (then the lost capture that follows) ends the drag once and stores the size reached`, async () => {
    const m = await setup(site);
    await dragBy(m.handle, site.dx, site.dy);
    assert.equal(m.size(), site.reached, "vacuity: the pane follows the pointer");
    if (site.name.startsWith("Community")) assert.notEqual(community.resizing, null, "vacuity: the slide transition is off mid-drag");
    await pointer(m.handle, "pointercancel");
    await pointer(m.handle, "lostpointercapture");
    assert.equal(m.size(), site.reached, "the size reached is kept");
    assert.equal(stored(site.key), String(site.reached), "and stored");
    assert.equal(writesOf(site.key), 1, "once");
    if (site.name.startsWith("Community")) assert.equal(community.resizing, null, "the slide transition is back on");
    await pointer(m.handle, "pointermove", pos.x + 50, pos.y + 50);
    assert.equal(m.size(), site.reached, "a hover after the end resizes nothing");
    await m.unmount();
  });

  test(`${site.name}: a lost capture alone ends the drag and stores the size reached`, async () => {
    const m = await setup(site);
    await dragBy(m.handle, site.dx, site.dy);
    await pointer(m.handle, "lostpointercapture");
    assert.equal(m.size(), site.reached);
    assert.equal(stored(site.key), String(site.reached));
    await pointer(m.handle, "pointermove", pos.x + 50, pos.y + 50);
    assert.equal(m.size(), site.reached, "a hover after the end resizes nothing");
    assert.equal(writesOf(site.key), 1);
    await m.unmount();
  });

  test(`${site.name}: a setPointerCapture that throws starts nothing, and a later move with no button held changes nothing`, async () => {
    const m = await setup(site, () => { throw new dom.window.DOMException("no such pointer", "NotFoundError"); });
    await dragBy(m.handle, site.dx, site.dy);
    assert.equal(m.size(), site.start, "the pane did not move");
    if (site.name.startsWith("Community")) assert.equal(community.resizing, null, "the slide transition stays on");
    await pointer(m.handle, "pointerup");
    assert.equal(writesOf(site.key), 0, "nothing stored");
    await m.unmount();
  });

  test(`${site.name}: Escape puts back the size at the press and stores nothing`, async () => {
    const m = await setup(site);
    await dragBy(m.handle, site.dx, site.dy);
    assert.equal(m.size(), site.reached, "vacuity");
    await escape();
    assert.equal(m.size(), site.start, "back to the start");
    await pointer(m.handle, "pointermove", pos.x + 50, pos.y + 50);
    await pointer(m.handle, "pointerup");
    assert.equal(m.size(), site.start, "the drag is over: the later move and release change nothing");
    assert.equal(writesOf(site.key), 0, "nothing stored");
    if (site.name.startsWith("Community")) assert.equal(community.resizing, null);
    await m.unmount();
  });

  test(`${site.name}: another pointer's move and release during a drag change nothing and do not end it`, async () => {
    const m = await setup(site);
    await dragBy(m.handle, site.dx, site.dy);
    assert.equal(m.size(), site.reached, "vacuity");
    await pointer(m.handle, "pointermove", pos.x + 70, pos.y + 70, "touch", 2);
    assert.equal(m.size(), site.reached, "a second finger's move resizes nothing");
    await pointer(m.handle, "pointerup", pos.x + 70, pos.y + 70, "touch", 2);
    await pointer(m.handle, "pointercancel", pos.x + 70, pos.y + 70, "touch", 2);
    assert.equal(writesOf(site.key), 0, "nor does its release end the drag");
    await pointer(m.handle, "pointermove", pos.x - site.dx / 2, pos.y - site.dy / 2);
    const half = site.start + (site.reached - site.start) / 2;
    assert.equal(m.size(), half, "the first pointer still drives it");
    await pointer(m.handle, "pointerup");
    assert.equal(stored(site.key), String(half), "and its release commits");
    assert.equal(writesOf(site.key), 1);
    await m.unmount();
  });
}

test("page divider removed mid-drag (theatre by keyboard): the drag ends then, a later blur writes nothing, and the new divider drags", async () => {
  const site = SITES[0]!;
  const m = await setup(site);
  const rootEl = m.handle.parentElement!;
  await dragBy(m.handle, -50, 0);
  assert.equal(m.size(), 370, "vacuity");
  await act(async () => { page.applyMode!("theatre"); });
  await settle();
  assert.equal(page.mode, "theatre");
  assert.ok(rootEl.querySelector("[data-handle]") === null, "vacuity: the divider is gone");
  const before = { writes: writes.length, chatWidth: stored("chatWidth"), v: html().getPropertyValue("--chat-width") };
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("blur")); });
  assert.deepEqual({ writes: writes.length, chatWidth: stored("chatWidth"), v: html().getPropertyValue("--chat-width") }, before,
    "a blur after the divider went away writes nothing");
  await act(async () => { page.applyMode!("normal"); });
  await settle();
  const handle = rootEl.querySelector<HTMLElement>("[data-handle]")!;
  handle.setPointerCapture = () => {};
  handle.hasPointerCapture = () => false;
  handle.releasePointerCapture = () => {};
  const start = m.size()!;
  await dragBy(handle, -30, 0);
  assert.equal(m.size(), start + 30, "the new divider follows the pointer");
  await pointer(handle, "pointerup");
  assert.equal(stored("chatWidth"), String(start + 30));
  await m.unmount();
});

test("a Community side panel closed mid-drag: the drag ends with the width reached, a later blur writes nothing, and the reopened divider drags", async () => {
  resetStorage();
  pos = { x: 1000, y: 500 };
  const m = await render(e(CommunityView, { side: "mem" }));
  const outer = m.host.querySelector<HTMLElement>("[data-outer]")!;
  const handleOf = () => {
    const h = m.host.querySelector<HTMLElement>("[data-wrap] > div")!;
    h.setPointerCapture = () => {}; h.hasPointerCapture = () => false; h.releasePointerCapture = () => {};
    return h;
  };
  writes.length = 0;
  await dragBy(handleOf(), -60, 0);
  assert.equal(outer.style.width, "268px", "vacuity");
  await m.rerender(e(CommunityView, { side: "mem", open: false }));
  assert.equal(stored("mxMemWidth"), "268", "the width reached is stored when the divider goes");
  assert.equal(community.resizing, null, "the slide transition is back on");
  const n = writes.length;
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("blur")); });
  assert.equal(writes.length, n, "a blur after it writes nothing");
  await m.rerender(e(CommunityView, { side: "mem", open: true }));
  await dragBy(handleOf(), -20, 0);
  assert.equal(outer.style.width, "288px", "the reopened divider follows the pointer");
  await m.unmount();
});

test("a window that loses focus mid-drag ends it like a cancel (Community's members divider)", async () => {
  const site = SITES.find((s) => s.name === "Community mem")!;
  const m = await setup(site);
  await dragBy(m.handle, site.dx, site.dy);
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("blur")); });
  assert.equal(stored(site.key), String(site.reached));
  assert.equal(community.resizing, null);
  await pointer(m.handle, "pointermove", pos.x - 50, pos.y);
  assert.equal(m.size(), site.reached);
  await m.unmount();
});

// The page divider's snap zones (panelSnap.ts): 1440 px wide, Full past 1300 raw, the fold below 150.
// Max 1380 (1440 - 60), min 200.
for (const z of [{ zone: "full", dx: -1100, clamped: 1380 }, { zone: "chatFolded", dx: 250, clamped: 200 }] as const) {
  test(`page divider: a cancel inside the ${z.zone} zone arms nothing, keeps the clamped width and leaves the outline off`, async () => {
    const site = SITES[0]!;
    const m = await setup(site);
    await dragBy(m.handle, z.dx, 0);
    assert.equal(page.snapZone, z.zone, "vacuity: the zone is armed and outlined mid-drag");
    assert.equal(m.size(), z.clamped, "vacuity: clamped");
    await pointer(m.handle, "pointercancel");
    await settle();
    assert.equal(page.snapZone, null, "the outline is off");
    assert.equal(page.mode, "normal", "no snap");
    assert.equal(html().getPropertyValue("--chat-width"), `${z.clamped}px`, "the clamped width is kept");
    assert.equal(stored("chatWidth"), String(z.clamped));
    assert.equal(stored("panelMode"), null);
    await m.unmount();
  });

  test(`page divider: a pointerup inside the ${z.zone} zone still snaps`, async () => {
    const site = SITES[0]!;
    const m = await setup(site);
    await dragBy(m.handle, z.dx, 0);
    await pointer(m.handle, "pointerup");
    await settle();
    assert.equal(page.mode, z.zone);
    assert.equal(page.snapZone, null);
    assert.equal(stored("panelMode"), z.zone);
    await m.unmount();
  });
}

test("video bottom edge: a touch drag (movementY 0) moves the edge", async () => {
  const site = SITES.find((s) => s.key === "video_h")!;
  const m = await setup(site);
  await dragBy(m.handle, 0, -150, 6, "touch");
  assert.equal(m.size(), 350, "dragging up 150 px takes 150 px off the video");
  await pointer(m.handle, "pointerup", pos.x, pos.y, "touch");
  assert.equal(stored("video_h"), "350");
  await m.unmount();
});
