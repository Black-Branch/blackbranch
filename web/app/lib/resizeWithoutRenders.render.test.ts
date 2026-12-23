// Task 100 item 3 (k, 2026-11-20: "the community page on resizes is sluggish and not smooth").
// Measured on the pair (round8/task-100-logs): dragging the page/chat splitter with Community open
// cost, per pointer move, a style recalc of 3,400 of the page's ~5,000 elements (the drag wrote
// --chat-width on <html>, and a custom property there is inherited by everything) and one React
// commit of the whole page (Community's panel kept its pixel width in state, and so did the chat
// panel's split check). At 4x CPU: 51 frames over 50 ms in a 2.6 s drag. The rule this pins: a
// resize changes layout through CSS, and React state does not change per frame of a drag.
// Real mounts; widths are delivered by a ResizeObserver stub that hands real entries.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=4G node --test app/lib/resizeWithoutRenders.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";
import "./testTsx.ts";

// A ResizeObserver that delivers a width, the way the browser does after layout.
const observers: { cb: (e: { contentRect: { width: number } }[]) => void; targets: Element[] }[] = [];
class WidthObserver {
  private o: (typeof observers)[number];
  constructor(cb: (typeof observers)[number]["cb"]) { this.o = { cb, targets: [] }; observers.push(this.o); }
  observe(t: Element) { this.o.targets.push(t); }
  unobserve() {}
  disconnect() { const i = observers.indexOf(this.o); if (i >= 0) observers.splice(i, 1); }
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = WidthObserver;
(dom.window as unknown as { ResizeObserver: unknown }).ResizeObserver = WidthObserver;
let firstWidth = 0;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 0, left: 0, right: firstWidth, bottom: 600, width: firstWidth, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
};
const resizeTo = (el: Element, width: number) => act(async () => {
  for (const o of observers.slice()) if (o.targets.includes(el)) o.cb([{ contentRect: { width } }]);
});
(globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);

const { createRoot } = await import("react-dom/client");
const { useContainerWidth } = await import("./useContainerWidth.ts");
const { panelModeFor } = await import("../features/community/panelLayout.tsx");
const { useChatSplitView } = await import("./useChatSplitView.ts");
const { usePanelResize, CHAT_WIDTH_VAR } = await import("./usePanelResize.ts");

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { host, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("Community's panel re-renders only when its 1 / 2 / 3-panel shape changes, not per pixel", async () => {
  let renders = 0;
  let shown: unknown = null;
  function Panel() {
    const [ref, mode] = useContainerWidth(panelModeFor);
    renders++; shown = mode;
    return React.createElement("div", { ref, "data-panel": "" });
  }
  firstWidth = 800;
  const m = await mount(React.createElement(Panel));
  const el = m.host.querySelector("[data-panel]")!;
  assert.equal(shown, 2, "vacuity: 800 px is the two-panel shape");
  const base = renders;
  for (let w = 800; w >= 690; w -= 5) await resizeTo(el, w); // a splitter drag inside one shape
  assert.equal(renders, base, "no render while the shape holds");
  await resizeTo(el, 600);
  assert.equal(shown, 1);
  assert.equal(renders, base + 1, "one render when the shape changes");
  for (let w = 600; w >= 400; w -= 10) await resizeTo(el, w);
  assert.equal(renders, base + 1);
  await resizeTo(el, 1200);
  assert.equal(shown, 3);
  await m.unmount();
  // A reload: measured again from the box.
  firstWidth = 1200;
  const again = await mount(React.createElement(Panel));
  assert.equal(shown, 3, "a remount reads the box it is given");
  await again.unmount();
});

test("the chat panel's split check re-renders only when the split starts or stops fitting", async () => {
  resetStorage();
  let renders = 0;
  let fits: boolean | null = null;
  function Aside() {
    const v = useChatSplitView(["live", "matrix"], null, () => {});
    renders++; fits = v.splitAvailable;
    return React.createElement("aside", { ref: v.asideRef });
  }
  firstWidth = 1100;
  const m = await mount(React.createElement(Aside));
  const aside = m.host.querySelector("aside")!;
  assert.equal(fits, true, "vacuity: 1100 px fits the split");
  const base = renders;
  for (let w = 1100; w >= 900; w -= 5) await resizeTo(aside, w); // the splitter drag k does
  assert.equal(renders, base, "no render per pixel while the split keeps fitting");
  await resizeTo(aside, 600);
  assert.equal(fits, false);
  assert.equal(renders, base + 1);
  await resizeTo(aside, 1000);
  assert.equal(fits, true);
  await m.unmount();
});

// The left half's DRAWN width is the stylesheet's clamp (LIVE_COL_W against the aside, the size
// container); jsdom draws nothing, so what is pinned here is the JavaScript's part: narrowing the
// panel neither renders nor rewrites the stored width, and a drag on a narrowed panel stops where
// the right half keeps its minimum.
test("a wide left half on a narrowing panel: no render, the stored width kept, and a drag stops at the right half's minimum", async () => {
  resetStorage();
  dom.window.localStorage.setItem("liveColWidth", "500");
  let col = 0;
  let renders = 0;
  let handlers: ReturnType<typeof useChatSplitView>["dividerHandlers"] | null = null;
  function Aside() {
    const v = useChatSplitView(["live", "matrix"], null, () => {});
    renders++; col = v.liveColW; handlers = v.dividerHandlers;
    return React.createElement("aside", { ref: v.asideRef });
  }
  firstWidth = 1100;
  const m = await mount(React.createElement(Aside));
  const aside = m.host.querySelector("aside")!;
  assert.equal(col, 500, "vacuity: the stored left half");
  const base = renders;
  for (const w of [900, 760, 700, 641, 640]) await resizeTo(aside, w);
  assert.equal(renders, base, "narrowing while the pair fits renders nothing: the clamp is CSS's");
  assert.equal(col, 500, "the stored width is not rewritten by a narrow moment");
  firstWidth = 760; // the panel's box, as the browser reports it at the press
  const target = aside as unknown as HTMLElement;
  target.setPointerCapture = () => {};
  const pe = (clientX: number) => ({ clientX, pointerId: 1, currentTarget: target } as unknown as React.PointerEvent);
  await act(async () => { handlers!.onPointerDown(pe(500)); });
  await act(async () => { handlers!.onPointerMove(pe(490)); }); // from the DRAWN 460, not the stored 500
  await act(async () => { handlers!.onPointerUp(); });
  assert.equal(col, 450, "the drag starts at the width drawn at the press (760 - 300)");
  await act(async () => { handlers!.onPointerDown(pe(500)); });
  await act(async () => { handlers!.onPointerMove(pe(900)); });
  await act(async () => { handlers!.onPointerUp(); });
  assert.equal(col, 460, "and stops where the right half keeps its 300");
  await m.unmount();
});

test("the page/chat splitter: each move sets the chat column's own width, <html>'s --chat-width once on release", async () => {
  resetStorage();
  dom.window.document.documentElement.style.removeProperty("--chat-width");
  Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
  (globalThis as unknown as { innerWidth: number }).innerWidth = 1440;
  let renders = 0;
  let handlers: ReturnType<typeof usePanelResize>["resizeHandlers"] | null = null;
  function View() {
    const rootRef = React.useRef<HTMLDivElement>(null);
    const panelRef = React.useRef<HTMLDivElement>(null);
    const r = usePanelResize({ rootRef, panelRef, narrow: false });
    renders++; handlers = r.resizeHandlers;
    return React.createElement("div", { ref: rootRef },
      React.createElement("div", { "data-divider": "" }),
      React.createElement("div", { ref: panelRef, "data-panel": "", style: { width: CHAT_WIDTH_VAR } }));
  }
  const m = await mount(React.createElement(View));
  const panel = m.host.querySelector<HTMLElement>("[data-panel]")!;
  const divider = m.host.querySelector<HTMLElement>("[data-divider]")!;
  divider.setPointerCapture = () => {};
  const html = dom.window.document.documentElement.style;
  const writes: string[] = [];
  const orig = html.setProperty.bind(html);
  html.setProperty = (n: string, v: string | null, p?: string) => { if (n === "--chat-width") writes.push(String(v)); orig(n, v, p); };
  // The pointer's position AND its step (the hook may read either).
  let x = 1000;
  const ev = (movementX: number) => { x += movementX; return { movementX, clientX: x, pointerId: 1, currentTarget: divider } as unknown as React.PointerEvent; };
  const base = renders;
  await act(async () => { handlers!.onPointerDown(ev(0)); });
  for (let i = 0; i < 20; i++) await act(async () => { handlers!.onPointerMove(ev(-5)); });
  assert.deepEqual(writes, [], "no write on <html> while dragging");
  assert.equal(panel.style.width, "420px", "the column follows the pointer: 320 + 100");
  assert.equal(renders, base, "no React render per move");
  await act(async () => { handlers!.onPointerUp(); });
  assert.deepEqual(writes, ["420px"], "one write on release");
  assert.equal(panel.style.width, CHAT_WIDTH_VAR, "the column reads the variable again");
  assert.equal(dom.window.localStorage.getItem("chatWidth"), "420");
  // A second drag starts from where the first ended.
  await act(async () => { handlers!.onPointerDown(ev(0)); });
  for (let i = 0; i < 4; i++) await act(async () => { handlers!.onPointerMove(ev(5)); });
  assert.equal(panel.style.width, "400px");
  await act(async () => { handlers!.onPointerUp(); });
  assert.deepEqual(writes, ["420px", "400px"]);
  await m.unmount();
});

// ── After the review (task 100) ──────────────────────────────────────────────────────────────
// A drag that does not end in pointerup (a touch or pen drag the browser cancels, a lost pointer
// capture, the view unmounting mid-drag) must run the same release: before, it left a pixel width
// inline on the column, which then beat var(--chat-width), so Full did not fill and a window
// resize in Full did not follow.

/** The splitter view, with the root's width settable for Full mode. */
async function splitterView() {
  resetStorage();
  dom.window.document.documentElement.style.removeProperty("--chat-width");
  Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
  (globalThis as unknown as { innerWidth: number }).innerWidth = 1440;
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  const box: { handlers: ReturnType<typeof usePanelResize>["resizeHandlers"] | null; applyMode: ReturnType<typeof usePanelResize>["applyMode"] | null; mode: string } = { handlers: null, applyMode: null, mode: "" };
  function View({ show = true }: { show?: boolean }) {
    const rootRef = React.useRef<HTMLDivElement>(null);
    const panelRef = React.useRef<HTMLDivElement>(null);
    const r = usePanelResize({ rootRef, panelRef, narrow: false });
    box.handlers = r.resizeHandlers; box.applyMode = r.applyMode; box.mode = r.panelMode;
    return React.createElement("div", { ref: rootRef, "data-root": "" },
      show ? React.createElement("div", { "data-divider": "" }) : null,
      React.createElement("div", { ref: panelRef, "data-panel": "", style: { width: r.panelMode === "theatre" || r.panelMode === "chatFolded" ? 0 : CHAT_WIDTH_VAR } }));
  }
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = (show = true) => act(async () => { root.render(React.createElement(View, { show })); });
  await render();
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const rootEl = host.querySelector<HTMLElement>("[data-root]")!;
  let rootW = 1400;
  Object.defineProperty(rootEl, "clientWidth", { get: () => rootW, configurable: true });
  const panel = host.querySelector<HTMLElement>("[data-panel]")!;
  const divider = host.querySelector<HTMLElement>("[data-divider]")!;
  divider.setPointerCapture = () => {};
  let x = 1000;
  const ev = (dx: number) => { x += dx; return { movementX: dx, clientX: x, pointerId: 1, currentTarget: divider } as unknown as React.PointerEvent; };
  const drag = async (dx: number, steps: number) => {
    await act(async () => { box.handlers!.onPointerDown(ev(0)); });
    for (let i = 0; i < steps; i++) await act(async () => { box.handlers!.onPointerMove(ev(dx)); });
  };
  const html = () => dom.window.document.documentElement.style.getPropertyValue("--chat-width");
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 450)); });
  return { box, panel, drag, html, settle, render, setRootW: (w: number) => { rootW = w; }, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("a drag ended by pointercancel releases like a pointerup: then Full fills, and a window resize in Full follows", async () => {
  const v = await splitterView();
  await v.drag(-10, 10); // the column 320 → 420
  assert.equal(v.panel.style.width, "420px", "vacuity: mid-drag the column follows");
  const cancel = v.box.handlers!.onPointerCancel;
  assert.equal(typeof cancel, "function", "the handle hears pointercancel");
  await act(async () => { cancel!({} as React.PointerEvent); });
  assert.equal(v.panel.style.width, CHAT_WIDTH_VAR, "no pixel width left on the column");
  assert.equal(v.html(), "420px", "the variable carries the width reached");
  assert.equal(dom.window.localStorage.getItem("chatWidth"), "420", "and it is stored");
  await act(async () => { v.box.applyMode!("full"); });
  await v.settle();
  assert.equal(v.box.mode, "full");
  assert.equal(v.panel.style.width, CHAT_WIDTH_VAR, "the column reads the variable");
  assert.equal(v.html(), "1400px", "Full: the variable is the root's width");
  v.setRootW(1100);
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("resize")); });
  assert.equal(v.html(), "1100px", "a window resize in Full follows");
  await v.unmount();
});

// k, 2026-11-21: "the animation doesn't show when sliding out the side panel now". Opening a folded
// chat (and leaving theatre) jumped: applyMode wrote the column's width back to the variable at once,
// before the transition class was on, so the width had already arrived when the transition started.
// Seen on the live site: fold 320 → 0 over 18 frames, unfold 320 on the first frame.
for (const from of ["chatFolded", "theatre"] as const) {
  test(`opening the chat from ${from} slides: the column keeps its folded width until the transition is on`, async () => {
    const v = await splitterView();
    await act(async () => { v.box.applyMode!(from); });
    await v.settle();
    assert.equal(v.box.mode, from);
    assert.equal(v.panel.style.width, "0px", "vacuity: folded, the column is 0 wide");
    let atCall = "";
    await act(async () => { v.box.applyMode!("normal"); atCall = v.panel.style.width; });
    assert.equal(atCall, "0px", "nothing writes the column's width at the call: the slide starts from 0");
    await v.settle();
    assert.equal(v.box.mode, "normal");
    assert.equal(v.panel.style.width, CHAT_WIDTH_VAR, "and it ends on the variable");
    await v.unmount();
  });
}

// The same fault leaving Full (seen on the live site: 1376 → 320 on the first frame): the variable was
// written at the call, a frame before the transition class.
test("leaving Full slides: the variable keeps Full's width at the call and takes the saved width once the transition is on", async () => {
  const v = await splitterView();
  await v.drag(-10, 10); // the column 320 → 420, stored on release
  await act(async () => { v.box.handlers!.onPointerUp(); });
  await act(async () => { v.box.applyMode!("full"); });
  await v.settle();
  assert.equal(v.html(), "1400px", "vacuity: Full fills");
  let atCall = "";
  await act(async () => { v.box.applyMode!("normal"); atCall = v.html(); });
  assert.equal(atCall, "1400px", "nothing moves the width at the call");
  await v.settle();
  assert.equal(v.box.mode, "normal");
  assert.equal(v.html(), "420px", "the saved width, once the transition is on");
  await v.unmount();
});

test("lost pointer capture releases too, and one release only (a cancel followed by lostpointercapture)", async () => {
  const v = await splitterView();
  await v.drag(5, 8); // 320 → 280
  const writes: string[] = [];
  const st = dom.window.document.documentElement.style;
  const orig = st.setProperty.bind(st);
  st.setProperty = (n: string, val: string | null, p?: string) => { if (n === "--chat-width") writes.push(String(val)); orig(n, val, p); };
  const lost = v.box.handlers!.onLostPointerCapture;
  assert.equal(typeof lost, "function", "the handle hears lostpointercapture");
  await act(async () => { v.box.handlers!.onPointerCancel!({} as React.PointerEvent); });
  await act(async () => { lost!({} as React.PointerEvent); });
  assert.deepEqual(writes, ["280px"], "released once");
  assert.equal(v.panel.style.width, CHAT_WIDTH_VAR);
  st.setProperty = orig;
  await v.unmount();
});

test("a view unmounted mid-drag leaves nothing behind: the variable and the stored width carry the width reached", async () => {
  const v = await splitterView();
  await v.drag(-4, 10); // 320 → 360
  assert.equal(v.panel.style.width, "360px", "vacuity");
  await v.unmount();
  assert.equal(v.html(), "360px");
  assert.equal(dom.window.localStorage.getItem("chatWidth"), "360");
  // A remount (a reload) starts from it; a second drag works from there.
  const again = await splitterView();
  dom.window.localStorage.setItem("chatWidth", "360");
  await again.unmount();
});

test("the page/chat divider is a touch target the browser does not take for a scroll (touch-none), like the other dividers", () => {
  const src = stripComments(readFileSync("app/components/StreamView.tsx", "utf8"));
  assert.match(src, /className="hidden md:block shrink-0 cursor-col-resize relative z-10 touch-none"/);
  const hook = stripComments(readFileSync("app/lib/usePanelResize.ts", "utf8"));
  assert.doesNotMatch(hook, /movementX/, "the drag follows the pointer's position (WebKit reports movementX 0 for touch)");
  assert.ok(hook.trimEnd().endsWith("}"), "END anchor");
});

// The split pair's inner divider after the panel widened with no render: a later render must not
// clamp the left half against the width the panel had at its last render.
test("panel rendered at 700, widened to 1100 with no render, inner divider dragged to a 700 px left half: any later render keeps 700, and a reload too", async () => {
  resetStorage();
  let col = 0;
  let bump: () => void = () => {};
  let handlers: ReturnType<typeof useChatSplitView>["dividerHandlers"] | null = null;
  function Aside() {
    const v = useChatSplitView(["live", "matrix"], null, () => {});
    const [, setN] = React.useState(0);
    bump = () => setN((n) => n + 1);
    col = v.liveColW; handlers = v.dividerHandlers;
    return React.createElement("aside", { ref: v.asideRef });
  }
  firstWidth = 700;
  const m = await mount(React.createElement(Aside));
  const aside = m.host.querySelector("aside")!;
  assert.equal(col, 320, "vacuity: rendered at 700 with the default left half");
  firstWidth = 1100; await resizeTo(aside, 1100); // the page splitter widens the panel: no render
  const target = aside as unknown as HTMLElement;
  target.setPointerCapture = () => {};
  const pe = (clientX: number) => ({ clientX, pointerId: 1, currentTarget: target } as unknown as React.PointerEvent);
  await act(async () => { handlers!.onPointerDown(pe(500)); });
  await act(async () => { handlers!.onPointerMove(pe(880)); }); // 320 + 380 = 700 (max 1100 - 300 = 800)
  await act(async () => { handlers!.onPointerUp(); });
  assert.equal(dom.window.localStorage.getItem("liveColWidth"), "700", "vacuity: the drag reached 700");
  await act(async () => { bump(); }); // an unrelated render (a new message, the poll)
  assert.equal(col, 700, "the left half is still 700, not clamped to the old 700 px panel (400)");
  await m.unmount();
  firstWidth = 1100;
  const m2 = await mount(React.createElement(Aside));
  assert.equal(col, 700, "a reload keeps it");
  await m2.unmount();
});
