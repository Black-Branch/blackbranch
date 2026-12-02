// Edit layout, mounted for real (EditLayout.tsx inside HomeView): the grip carries a card (it
// follows the pointer, the others make room as it travels, the drop settles it), a long press on
// a touch screen lifts it, the corner resizes it, the keys and the ⋯ menu do every move, Escape and
// a stolen touch (pointercancel, touchcancel) put everything back, and every change of the
// arrangement glides on the compositor (cardMotion.ts: `translate` only, the site's durations;
// nothing under reduced motion).
//
// jsdom has no layout, so each card's box is stubbed FROM THE CELL IT CARRIES at the time it is read
// (task 102: its --p<cols> grid area, written from gridPlace.place — so a live re-arrangement moves
// the boxes, as a browser would; a card that appears mid-gesture is laid out too, and a card's
// `translate` moves its box, as a browser draws it). The grid's column count is the stylesheet's
// --home-cols (stubbed: jsdom has no container queries). The grip and the corner receive the
// gesture's events themselves (pointer capture). The pixel proof is the real-browser look
// (round8/task-102-shots/).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/home/editLayout.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream", "platform.youtube.vodPlaylist": "PLexampleexampleexample" });
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
const { HomeView } = await import("./HomeView.tsx");
const { productLayout, serializeLayout, setFolded, setSize, hideWidget } = await import("./widgetLayout.ts");
type Layout = ReturnType<typeof productLayout>;
// The fixture's layout when a test names none: the product's with the own card closed (Home under
// the player shows the own card since task 113; these gestures were written against the grid
// without it). Signed out the sign-in card is always drawn, so a test without a layout is signed in.
const NO_OWN: Layout = hideWidget(productLayout(), "me");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;
// jsdom has no scrolling; the drag's edge-scroll calls it.
(dom.window.HTMLElement.prototype as unknown as { scrollBy: () => void }).scrollBy = () => {};
// jsdom has no Web Animations: record what the cards are asked to animate.
type Anim = { id: string; frames: Keyframe[]; opts: KeyframeAnimationOptions };
const anims: Anim[] = [];
(dom.window.HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  anims.push({ id: this.dataset.widget ?? this.parentElement?.dataset.widget ?? "?", frames, opts });
  const a = { cancel() {}, onfinish: null as null | (() => void), oncancel: null, finish() {} };
  // holdFades: an exit fade that never finishes (a hidden tab does not run it).
  if (!(holdFades && frames.some((f) => f.opacity === 0 || f.opacity === "0"))) setTimeout(() => a.onfinish?.(), 0);
  return a;
};
// The signed-in own card (the account card's ProfileCardBody) reads the bare global.
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
// …and measures with a ResizeObserver (jsdom has none; nothing here depends on its callbacks).
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
let reducedMotion = false;
let holdFades = false;
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: reducedMotion && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} });
dom.window.document.documentElement.style.setProperty("--anim-default", "200ms");
dom.window.document.documentElement.style.setProperty("--anim-fast", "150ms");

const data = {
  status: { live: false, viewers: null, community: null },
  lastStream: null,
  news: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ id: `n${i}`, feedId: 1, feedTitle: "Feed", guid: `g${i}`, title: `Headline ${i}`, link: null, summary: null, imageUrl: null, publishedAt: null })),
  vods: [{ id: "v1", title: "Replay", duration: "1:00:00", when: "1d ago" }],
  threads: [{ roomId: "!c", roomName: "Content", eventId: "$e", title: "A thread", replyCount: 1, lastTs: 0 }],
  boards: null,
  platforms: [],
  generatedAt: "2026-09-25T12:00:00.000Z",
};

function rect(x: number, y: number, w: number, h: number) {
  return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON() {} };
}

type MountOpts = { variant?: "compact" | "grid"; signedIn?: boolean; editing?: boolean; highlights?: boolean; cols?: 1 | 2 | 3 | 4; layout?: Layout };
async function mount(opts: MountOpts = {}) {
  const { variant = "compact", signedIn = variant === "compact", editing: edit0 = true, highlights = false, cols = 4, layout: layout0 = variant === "compact" ? NO_OWN : productLayout() } = opts;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const box: { layout: Layout; writes: number; saves: number } = { layout: layout0, writes: 0, saves: 0 };
  const pinned = [{ id: 1, platform: "native", name: "a", text: "a pinned line", emotes: null, ts: 0 }];
  let body: object = highlights ? { ...data, highlights: pinned } : data;
  const ctl: { setBody?: (b: object) => void; setLayout?: (l: Layout) => void } = {};
  function Harness() {
    const [layout, setLayout] = React.useState<Layout>(layout0);
    const [b, setB] = React.useState<object>(body);
    const [editing, setEditing] = React.useState(edit0);
    ctl.setBody = setB;
    ctl.setLayout = setLayout;
    const editor = {
      editing, setEditing,
      // As the real store (useHomeLayout): it holds the stored STRING, so a write that changes
      // nothing re-renders nothing.
      update: (fn: (l: Layout) => Layout) => {
        box.writes++;
        const next = fn(box.layout);
        if (serializeLayout(next) === serializeLayout(box.layout)) return;
        box.layout = next;
        setLayout(next);
      },
      reset: () => {}, saveForEveryone: async () => true, clearSite: async () => true,
      hasOwn: false, siteSet: false, isAdmin: false, signedIn, save: () => { box.saves++; },
    };
    return React.createElement(HomeView, {
      data: b as never, loading: false, error: false, active: true, signedIn, signedInAs: signedIn ? "@a:example.org" : null, variant, selectedVodId: null,
      onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {}, layout, editor,
    });
  }
  await act(async () => { root.render(React.createElement(Harness)); });
  // Boxes: the grid 1200 wide at (0, 0), `cols` columns with 12px gaps, rows of 46px (one card
  // frame + one title line, cardRows.ts ROW_PX) with 12px gaps: a card's box is the block its own
  // --p<cols> area names, read from the DOM each time, so a live re-arrangement or a card that
  // appears moves it; a `translate` set on a card moves its drawn box, as in a browser.
  const W = 1200, colPitch = (W + 12) / cols, rowPitch = 46 + 12;
  // How far the pane has scrolled: every box in the grid moves up by it, as in a browser.
  let scrollY = 0;
  const areaOf = (el: HTMLElement) => {
    const m = (el.getAttribute("style") ?? "").match(new RegExp(`--p${cols}:\\s*(\\d+) / (\\d+) / span (\\d+) / span (\\d+)`));
    return m ? { row: +m[1]!, col: +m[2]!, h: +m[3]!, w: +m[4]! } : null;
  };
  const boxOf = (el: HTMLElement) => {
    const a = areaOf(el);
    return a ? rect((a.col - 1) * colPitch, (a.row - 1) * rowPitch - scrollY, a.w * colPitch - 12, a.h * rowPitch - 12) : rect(0, 0, 0, 0);
  };
  const proto = dom.window.HTMLElement.prototype as unknown as { getBoundingClientRect: () => unknown };
  const real = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (!host.contains(this)) return real.call(this);
    if (this.matches("[data-home-cards], [data-home-lists], [data-home-grid]")) return rect(0, -scrollY, W, 2000);
    if (this.matches("[data-widget], [data-home-target]")) {
      const r = boxOf(this);
      const [tx = 0, ty = 0] = String(this.style.translate || "").split(/\s+/).map((v) => parseFloat(v) || 0);
      return rect(r.left + tx, r.top + ty, r.width, r.height);
    }
    return real.call(this);
  };
  // The grid's own width (the drop rule tells a card alone on its line by it).
  const offW = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "offsetWidth")!;
  Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get(this: HTMLElement) { return host.contains(this) && this.matches("[data-home-grid]") ? W : offW.get!.call(this); } });
  // The stylesheet's answers for the grid (globals.css "Home grid"): its column count and its row.
  const realStyle = dom.window.getComputedStyle;
  (dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle = (el: Element, ...rest: unknown[]) => {
    const st = (realStyle as (...a: unknown[]) => CSSStyleDeclaration).call(dom.window, el, ...rest);
    if (!(el instanceof dom.window.HTMLElement) || !el.matches("[data-home-grid]") || !host.contains(el)) return st;
    return new Proxy(st, { get: (t, k) => (k === "getPropertyValue" ? (n: string) => (n === "--home-cols" ? String(cols) : t.getPropertyValue(n)) : k === "gridAutoRows" ? "46px" : Reflect.get(t, k)) });
  };
  Object.defineProperty(doc, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      for (const el of Array.from(host.querySelectorAll<HTMLElement>("[data-widget]"))) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return el;
      }
      return doc.body;
    },
  });
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-widget="${id}"]`)!;
  const grip = (id: string) => card(id).querySelector<HTMLElement>('[aria-label^="Move "]')!;
  const corner = (id: string) => card(id).querySelector<HTMLElement>('[aria-label^="Resize "]')!;
  const order = () => [...host.querySelectorAll<HTMLElement>("[data-widget]")].map((e) => e.dataset.widget);
  const said = () => host.querySelector('[aria-live="polite"]')?.textContent ?? "";
  const unmount = async () => { await act(async () => root.unmount()); host.remove(); proto.getBoundingClientRect = real; Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", offW); (dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle = realStyle; doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove()); };
  /** A point on a card as it is laid out now: its middle, or near one edge. */
  const at = (id: string, where: "mid" | "left" | "right" | "top" | "bottom" | "corner" = "mid") => {
    const r = boxOf(card(id));
    const x = where === "left" ? r.left + 20 : where === "right" || where === "corner" ? r.right - 10 : r.left + r.width / 2;
    const y = where === "top" ? r.top + 10 : where === "bottom" || where === "corner" ? r.bottom - 10 : r.top + r.height / 2;
    return { x, y };
  };
  /** The point in the middle of grid cell (col, row), 1-based. */
  const cell = (col: number, row: number) => ({ x: (col - 1) * colPitch + 20, y: (row - 1) * rowPitch + 20 - scrollY });
  /** The pane scrolls by `dy` (a wheel, an edge scroll): the grid moves up under a still pointer. */
  const scroll = (dy: number) => { scrollY += dy; };
  /** A card's area on these columns, as drawn now. */
  const area = (id: string) => { const a = areaOf(card(id)); return a ? `${a.col},${a.row},${a.w},${a.h}` : "none"; };
  const target = () => { const t = host.querySelector<HTMLElement>("[data-home-target]"); const a = t ? areaOf(t) : null; return a ? `${a.col},${a.row},${a.w},${a.h}` : "none"; };
  /** A later re-render nobody asked for: the 60 s poll's new body (`change` = what changed in it). */
  const poll = (change: object = {}) => act(async () => { body = { ...body, ...change, generatedAt: new Date().toISOString() }; ctl.setBody!(body); });
  /** The layout arriving from the account (another device): not a write of this page. */
  const sync = (fn: (l: Layout) => Layout) => act(async () => { box.layout = fn(box.layout); ctl.setLayout!(box.layout); });
  return { host, box, card, grip, corner, order, said, poll, sync, pinned, unmount, at, cell, area, target, scroll };
}

const pointer = (el: EventTarget, type: string, x: number, y: number, pointerType = "mouse") => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, pointerType, button: 0, bubbles: true, cancelable: true }));
});
const key = (el: HTMLElement, k: string) => act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = (el: HTMLElement) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });


test("original path: the grip carries a card — it follows the pointer, the others make room as it travels, the drop settles it, written once", async () => {
  const m = await mount();
  assert.deepEqual(m.order(), ["status", "vods", "threads", "boards", "news"], "vacuity: the fixture's cards");
  const g = m.grip("news");
  const from = m.at("news", "top");
  await pointer(g, "pointerdown", from.x, from.y);
  await pointer(g, "pointermove", from.x + 4, from.y + 1);
  const t = m.at("threads", "left");
  await pointer(g, "pointermove", t.x, t.y); // over threads' left half → before threads
  assert.ok(m.card("news").hasAttribute("data-lifted"), "lifted");
  assert.match(String(m.card("news").style.translate), /px/, "the card itself follows the pointer");
  assert.deepEqual(m.order(), ["status", "vods", "news", "threads", "boards"], "the others made room before the drop");
  assert.equal(m.target(), m.area("news"), "the cells it will take are drawn stronger");
  assert.equal(m.box.writes, 0, "nothing written while it travels");
  await pointer(g, "pointermove", 20, 1900); // below every card → after the last
  assert.deepEqual(m.order(), ["status", "vods", "threads", "boards", "news"], "below the cards: to the end");
  await pointer(g, "pointermove", t.x, t.y);
  await pointer(g, "pointerup", t.x, t.y);
  assert.deepEqual(m.order(), ["status", "vods", "news", "threads", "boards"]);
  assert.equal(m.box.writes, 1, "one write for one drop");
  assert.match(m.said(), /^News: 3 of /);
  assert.ok(!m.card("news").hasAttribute("data-lifted"), "set down");
  assert.equal(String(m.card("news").style.translate || ""), "", "no follow left on it");
  assert.equal(m.target(), "none", "no cells drawn stronger after the drop");
  await m.unmount();
});

test("retry after a stolen touch: pointercancel (and a bare touchcancel) put everything back, and the next drag works", async () => {
  const m = await mount();
  const g = m.grip("news");
  const from = m.at("news", "top"), t = m.at("threads", "left");
  await pointer(g, "pointerdown", from.x, from.y, "touch");
  await pointer(g, "pointermove", t.x, t.y, "touch");
  assert.equal(m.order().indexOf("news"), 2, "vacuity: it was making room");
  await pointer(g, "pointercancel", t.x, t.y, "touch");
  assert.equal(m.box.writes, 0);
  assert.deepEqual(m.order(), ["status", "vods", "threads", "boards", "news"], "back where it was");
  await pointer(g, "pointerdown", from.x, from.y, "touch");
  await pointer(g, "pointermove", t.x, t.y, "touch");
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("touchcancel")); });
  assert.deepEqual(m.order(), ["status", "vods", "threads", "boards", "news"], "a touchcancel alone puts it back too");
  assert.equal(m.box.writes, 0);
  const s0 = m.at("status", "left");
  await pointer(g, "pointerdown", from.x, from.y, "touch");
  await pointer(g, "pointermove", s0.x, s0.y, "touch"); // the status card's left half → before status
  await pointer(g, "pointerup", s0.x, s0.y, "touch");
  assert.equal(m.order()[0], "news");
  assert.equal(m.box.writes, 1);
  await m.unmount();
});

test("retry: the card moving in the page loses its pointer capture, so the moves and the release land elsewhere (measured on a phone: <html>) — the drag still follows and ends", async () => {
  const m = await mount();
  const body = m.card("news").querySelector<HTMLElement>("[data-card-body]")!;
  const n = m.at("news"), t = m.at("threads", "left");
  await pointer(body, "pointerdown", n.x, n.y, "touch");
  await wait(400);
  assert.ok(m.card("news").hasAttribute("data-lifted"), "vacuity: lifted by the long press");
  await pointer(doc.documentElement, "pointermove", t.x, t.y, "touch");
  assert.equal(m.order().indexOf("news"), 2, "a move heard on the page still carries it");
  await pointer(doc.documentElement, "pointerup", t.x, t.y, "touch");
  assert.ok(!m.card("news").hasAttribute("data-lifted"), "the release on the page set it down");
  assert.equal(m.box.writes, 1, "and it landed");
  const blocked = new dom.window.Event("touchmove", { cancelable: true });
  dom.window.dispatchEvent(blocked);
  assert.equal(blocked.defaultPrevented, false, "the page scrolls again");
  // Another pointer's release (a second finger) is not this gesture's.
  const g = m.grip("threads");
  const th = m.at("threads", "top");
  await pointer(g, "pointerdown", th.x, th.y);
  await pointer(g, "pointermove", 20, 1900);
  await act(async () => { doc.documentElement.dispatchEvent(new dom.window.PointerEvent("pointerup", { clientX: 0, clientY: 0, pointerId: 7, bubbles: true })); });
  assert.ok(m.card("threads").hasAttribute("data-lifted"), "still carried");
  await pointer(doc.documentElement, "pointerup", 20, 1900);
  assert.equal(m.order().at(-1), "threads");
  await m.unmount();
});

test("Escape puts everything back", async () => {
  const m = await mount();
  const g = m.grip("news");
  const from = m.at("news", "top"), t = m.at("threads", "left");
  await pointer(g, "pointerdown", from.x, from.y);
  await pointer(g, "pointermove", t.x, t.y);
  assert.equal(m.order().indexOf("news"), 2, "vacuity: it was making room");
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" })); });
  assert.equal(m.order().indexOf("news"), 4, "back at once");
  await pointer(g, "pointerup", t.x, t.y);
  assert.equal(m.box.writes, 0);
  assert.equal(m.order().indexOf("news"), 4);
  await m.unmount();
});

test("a press without a drag (a wobble under 4px) moves nothing", async () => {
  const m = await mount();
  const g = m.grip("news");
  const from = m.at("news", "top");
  await pointer(g, "pointerdown", from.x, from.y);
  await pointer(g, "pointermove", from.x + 2, from.y + 1);
  await pointer(g, "pointerup", from.x + 2, from.y + 1);
  assert.equal(m.box.writes, 0);
  assert.ok(!m.card("news").hasAttribute("data-lifted"));
  await m.unmount();
});

test("a touch screen: a long press on a card lifts it; a finger that moves first scrolls and lifts nothing; a stolen touch mid-press lifts nothing", async () => {
  const m = await mount();
  const body = m.card("news").querySelector<HTMLElement>("[data-card-body]")!;
  const n = m.at("news"), t = m.at("threads", "left");
  // Moved first: a scroll.
  await pointer(body, "pointerdown", n.x, n.y, "touch");
  await pointer(body, "pointermove", n.x, n.y + 30, "touch");
  await wait(400);
  assert.ok(!m.card("news").hasAttribute("data-lifted"), "a scroll is not a press");
  await pointer(body, "pointerup", n.x, n.y + 30, "touch");
  // The system takes the touch during the press.
  await pointer(body, "pointerdown", n.x, n.y, "touch");
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("touchcancel")); });
  await wait(400);
  assert.ok(!m.card("news").hasAttribute("data-lifted"), "touchcancel cleared the press");
  // Held still: lifted.
  await pointer(body, "pointerdown", n.x, n.y, "touch");
  await wait(400);
  assert.ok(m.card("news").hasAttribute("data-lifted"), "held: lifted");
  const blocked = new dom.window.Event("touchmove", { cancelable: true });
  dom.window.dispatchEvent(blocked);
  assert.equal(blocked.defaultPrevented, true, "lifted: the page does not scroll under the finger");
  await pointer(m.card("news"), "pointermove", t.x, t.y, "touch");
  assert.equal(m.order().indexOf("news"), 2, "it travels like a grip drag");
  await pointer(m.card("news"), "pointerup", t.x, t.y, "touch");
  assert.equal(m.box.writes, 1);
  const after = new dom.window.Event("touchmove", { cancelable: true });
  dom.window.dispatchEvent(after);
  assert.equal(after.defaultPrevented, false, "set down: the page scrolls again");
  // The block also sat on the element the finger first touched: it is gone from there too, or a
  // finger that starts on this card could never scroll the page again.
  const onCard = new dom.window.Event("touchmove", { cancelable: true, bubbles: true });
  body.dispatchEvent(onCard);
  assert.equal(onCard.defaultPrevented, false, "set down: a finger on this card scrolls the page again");
  // A press on a card's button is that button's, never a lift.
  await pointer(m.grip("threads"), "pointerup", 0, 0, "touch");
  await m.unmount();
});

test("keys on the grip: arrows step the card past its neighbours (and say where it is), Home and End to either end", async () => {
  const m = await mount();
  await key(m.grip("news"), "ArrowLeft");
  assert.deepEqual(m.order(), ["status", "vods", "threads", "news", "boards"]);
  assert.match(m.said(), /^News: 4 of 5$/);
  await key(m.grip("news"), "Home");
  assert.equal(m.order()[0], "news");
  await key(m.grip("news"), "End");
  assert.equal(m.order()[4], "news");
  await m.unmount();
});

test("motion: a move glides every card that moved with `translate` only, at the site's move duration; under reduced motion nothing glides", async () => {
  const m = await mount();
  anims.length = 0;
  await key(m.grip("news"), "Home");
  const moved = anims.filter((a) => a.frames.some((f) => "translate" in f));
  assert.ok(moved.length >= 2, `the cards that moved glide: ${anims.map((a) => a.id)}`);
  for (const a of anims) {
    for (const f of a.frames) for (const k of Object.keys(f)) assert.ok(["translate", "opacity", "offset", "easing", "composite"].includes(k), `compositor properties only: ${k}`);
  }
  assert.ok(moved.every((a) => a.opts.duration === 200), "the move duration is --anim-default");
  assert.ok(moved.every((a) => a.opts.easing === "cubic-bezier(0.45, 0, 0.55, 1)"), "a move eases symmetrically (in and out alike)");
  assert.ok(moved.every((a) => a.frames[a.frames.length - 1]!.translate === "0px 0px"), "each ends in its place");
  anims.length = 0;
  reducedMotion = true;
  await key(m.grip("news"), "End");
  reducedMotion = false;
  assert.equal(m.order()[4], "news", "vacuity: it moved");
  assert.equal(anims.length, 0, "reduced motion: instant");
  await m.unmount();
});

test("the corner: a drag across the cells takes the block from the card's first cell to the cell under the pointer, drawn as it is reached, written once at the release", async () => {
  const m = await mount();
  // Four columns: news sits at column 2, row 3, one column wide, its default six rows (place()).
  assert.equal(m.area("news"), "2,3,1,6", "vacuity: where news starts");
  const c = m.corner("news");
  const from = m.at("news", "corner");
  await pointer(c, "pointerdown", from.x, from.y);
  const to = m.cell(3, 10); // two columns (2 → 3), eight rows (3 → 10)
  await pointer(c, "pointermove", to.x, to.y);
  // Two columns and eight rows no longer fit beside the VODs at column 2: place() puts it at row 6,
  // and with the column at the line's end free in all its rows it grows into it (the gap rule).
  assert.equal(m.area("news"), "2,6,3,8", "the snapped size is drawn during the drag");
  assert.equal(m.target(), m.area("news"), "its cells are drawn stronger");
  // 8 rows hold 6 news lines: (8 × 58 − 12 − 26 frame − 28 title + 8) / (56 line + 8 gap) (cardRows.ts).
  assert.equal((m.card("news").textContent!.match(/Headline \d/g) ?? []).length, 6, "…and the lines its rows hold");
  assert.equal(m.box.writes, 0, "nothing written yet");
  const back = m.cell(2, 3); // under its smallest: one column, its minimum of three rows
  await pointer(c, "pointermove", back.x, back.y);
  assert.match(m.area("news"), /^\d+,\d+,1,3$/, "a drag above its smallest size stops there");
  await pointer(c, "pointermove", to.x, to.y);
  await pointer(c, "pointerup", to.x, to.y);
  assert.equal(m.box.writes, 1);
  const news = m.box.layout.find((p) => p.id === "news")!;
  assert.equal(news.w, 2);
  assert.equal(news.h, 8);
  assert.match(m.said(), /^News: 2 columns, 8 rows$/);
  assert.equal(m.target(), "none");
  await click(c); // the click a browser sends after the release of a drag
  assert.ok(doc.querySelector("[data-cell-picker]") === null, "the end of a drag opens no picker");
  await click(c);
  assert.ok(doc.querySelector("[data-cell-picker]") !== null, "the next click is a click");
  await m.unmount();
});

test("the corner: reaching the last column is the whole line (its own saved value); a card without a list is shaped in width only", async () => {
  const m = await mount();
  assert.equal(m.area("boards"), "1,3,1,6", "vacuity: the Leaderboard starts at column 1");
  const c = m.corner("boards");
  const from = m.at("boards", "corner");
  await pointer(c, "pointerdown", from.x, from.y);
  const to = m.cell(4, 8);
  await pointer(c, "pointermove", to.x, to.y);
  await pointer(c, "pointerup", to.x, to.y);
  assert.equal(m.box.layout.find((p) => p.id === "boards")!.w, "f", "all four columns: the whole line");
  assert.match(m.said(), /^Leaderboard: whole line, 6 rows$/);
  const s = m.corner("status");
  const sf = m.at("status", "corner");
  await pointer(s, "pointerdown", sf.x, sf.y);
  const st = m.cell(1, 9);
  await pointer(s, "pointermove", st.x, st.y);
  await pointer(s, "pointerup", st.x, st.y);
  const status = m.box.layout.find((p) => p.id === "status")!;
  assert.equal(status.w, 1, "one column");
  assert.equal(status.h, null, "What's going on keeps the height its content needs");
  assert.match(m.said(), /^What's going on: 1 column$/);
  await m.unmount();
});

test("the corner: Escape, pointercancel and Done mid-resize write nothing and draw the card as it was", async () => {
  for (const how of ["Escape", "pointercancel", "Done"] as const) {
    const m = await mount();
    const c = m.corner("news");
    const from = m.at("news", "corner");
    await pointer(c, "pointerdown", from.x, from.y);
    const to = m.cell(3, 10);
    await pointer(c, "pointermove", to.x, to.y);
    assert.equal(m.area("news"), "2,6,3,8", `${how}: vacuity, resizing`);
    if (how === "Escape") await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" })); });
    if (how === "pointercancel") await pointer(c, "pointercancel", to.x, to.y);
    if (how === "Done") await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
    await pointer(doc.documentElement, "pointerup", to.x, to.y);
    assert.equal(m.box.writes, 0, `${how}: nothing written`);
    assert.equal(m.area("news"), "2,3,1,6", `${how}: drawn as it was`);
    assert.equal(m.host.querySelector("[data-home-target]") === null, true, `${how}: no cells drawn stronger`);
    await m.unmount();
  }
});

test("the corner tapped (no drag) opens the cell picker: the pressed cell is the card's far corner, written once, focus back on the corner; Escape writes nothing", async () => {
  const m = await mount();
  const c = m.corner("news");
  const from = m.at("news", "corner");
  c.focus();
  await pointer(c, "pointerdown", from.x, from.y);
  await pointer(c, "pointermove", from.x + 2, from.y + 1); // a wobble is still a tap
  await pointer(c, "pointerup", from.x + 2, from.y + 1);
  const picker = () => doc.querySelector<HTMLElement>("[data-cell-picker]");
  // Opened by the click that follows the release, never by the release: on a phone the click comes
  // after it, and a picker already under the finger took that click as a pick (the pair's phone run).
  assert.ok(!picker(), "not yet at the release");
  await click(c);
  assert.ok(picker(), "the picker opened");
  const cells = () => [...picker()!.querySelectorAll<HTMLElement>("button[data-cell]")];
  assert.equal(new Set(cells().map((b) => b.dataset.cell!.split(",")[0])).size, 4, "four columns of cells");
  assert.ok(cells().find((b) => b.dataset.cell === "1,6")!.getAttribute("aria-pressed") === "true", "its size now is marked");
  assert.ok(cells().find((b) => b.dataset.cell === "1,2")!.getAttribute("aria-disabled") === "true", "under its smallest size: not offered");
  assert.equal(m.box.writes, 0, "a tap writes nothing");
  await act(async () => { dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.ok(!picker(), "Escape closed it");
  assert.equal(m.box.writes, 0, "and wrote nothing");
  await pointer(c, "pointerdown", from.x, from.y);
  await pointer(c, "pointerup", from.x, from.y);
  await click(c);
  await click(cells().find((b) => b.dataset.cell === "2,9")!);
  assert.ok(!picker(), "closed after a pick");
  assert.equal(m.box.writes, 1);
  const news = m.box.layout.find((p) => p.id === "news")!;
  assert.equal(`${news.w},${news.h}`, "2,9");
  assert.match(m.said(), /^News: 2 columns, 9 rows$/);
  same(active(), m.corner("news"), "focus is back on the corner");
  await key(m.corner("news"), "Enter");
  assert.ok(picker(), "Enter on the corner opens it too (the keyboard's way in)");
  same(active(), cells().find((b) => b.getAttribute("aria-pressed") === "true"), "focus starts on the size it has now");
  await m.unmount();
});

test("keys on the corner: ←/→ change the width in columns, ↑/↓ the rows; on one column only the rows", async () => {
  const m = await mount();
  await key(m.corner("news"), "ArrowRight");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.w, 2);
  await key(m.corner("news"), "ArrowDown");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.h, 7);
  await key(m.corner("news"), "ArrowUp");
  await key(m.corner("news"), "ArrowUp");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.h, 5);
  assert.match(m.said(), /^News: 2 columns, 5 rows$/);
  await key(m.corner("status"), "ArrowDown");
  assert.equal(m.box.layout.find((p) => p.id === "status")!.h, null, "a card without a list has no rows to change");
  await m.unmount();
  const one = await mount({ cols: 1 });
  const before = serializeLayout(one.box.layout);
  await key(one.corner("news"), "ArrowRight");
  await key(one.corner("news"), "ArrowLeft");
  assert.equal(serializeLayout(one.box.layout), before, "one column: the width does not change");
  await key(one.corner("news"), "ArrowDown");
  assert.equal(one.box.layout.find((p) => p.id === "news")!.h, 7, "…the rows do");
  assert.equal(one.box.layout.find((p) => p.id === "news")!.w, 1, "and the saved width is untouched");
  await one.unmount();
});

test("the ⋯ menu: moves, the card's settings, Fold and Hide — no widths, no rows (its size is its corner's); each one applies and the menu closes", async () => {
  // Signed out: the tray holds only what this test hides (signed in, Here now waits there too).
  const m = await mount({ signedIn: false, layout: productLayout() });
  await click(m.card("news").querySelector<HTMLElement>('[aria-label="News settings"]')!);
  const items = () => [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  const labels = items().map((b) => b.textContent!.replace(/ \((on|off)\)$/, "").replace(/^✓/, "").trim());
  assert.deepEqual(labels, ["Move earlier", "Move later", "Move to the top", "Move to the end", "Title", "Pictures", "Source and time", "Fold to its title", "Hide card"]);
  assert.doesNotMatch(doc.querySelector('[role="menu"]')!.textContent!, /Narrow|Wide|Full row|Rows|rows|Width/);
  await click(items().find((b) => b.textContent!.includes("Pictures"))!);
  assert.ok(doc.querySelector('[role="menu"]') === null, "closed after a pick");
  assert.ok(m.card("news").querySelector("[data-thumb]") === null, "pictures off");
  await click(m.card("news").querySelector<HTMLElement>('[aria-label="News settings"]')!);
  await click(items().find((b) => b.textContent === "Fold to its title")!);
  assert.equal(m.card("news").dataset.folded, "true", "folded");
  assert.match(m.area("news"), /,1$/, "folded: one row");
  assert.ok(m.card("news").querySelector("[data-card-body]")!.hasAttribute("hidden"), "its body is hidden (kept mounted)");
  await click(m.card("news").querySelector<HTMLElement>('[aria-label="News settings"]')!);
  await click(items().find((b) => b.textContent === "Open card")!);
  assert.equal(m.card("news").dataset.folded, undefined, "open again");
  await click(m.card("news").querySelector<HTMLElement>('[aria-label="News settings"]')!);
  await click(items().find((b) => b.textContent === "Hide card")!);
  await wait(20); // the card fades out (short, accelerating) before it goes
  assert.ok(!m.order().includes("news"));
  assert.equal(serializeLayout(m.box.layout).includes("-news"), true, "hidden, not removed: it waits in Add a card");
  const add = [...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.startsWith("Add a card"))!;
  assert.equal(add.textContent, "Add a card (1)");
  await click(add);
  await click(items().find((b) => b.textContent === "News")!);
  assert.ok(m.order().includes("news"), "back from the tray");
  await m.unmount();
});

test("the Edit layout bar: its buttons and nothing else — no sentence about how it works", async () => {
  for (const signedIn of [false, true]) {
    const m = await mount({ signedIn });
    const bar = m.host.querySelector<HTMLElement>('[role="region"][aria-label="Edit layout"]')!;
    assert.ok(bar, "vacuity: the bar");
    assert.equal(bar.querySelectorAll("p").length, 0, `signed ${signedIn ? "in" : "out"}: no paragraph`);
    assert.doesNotMatch(bar.textContent!, /Drag a card|follows your account|Kept on this device|resize it/);
    assert.ok([...bar.querySelectorAll("button")].some((b) => b.textContent === "Done"), "vacuity: Done is there");
    await m.unmount();
  }
});

test("in Edit layout the cells are drawn behind the cards (the grid says so); outside it they are not", async () => {
  const m = await mount();
  assert.equal(m.host.querySelector("[data-home-grid]")!.hasAttribute("data-editing"), true);
  await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
  assert.equal(m.host.querySelector("[data-home-grid]")!.hasAttribute("data-editing"), false);
  await m.unmount();
});

test("Review Focus 4: a layout arriving from the account while a card is carried or resized ends the gesture with nothing written, and the arriving layout is drawn", async () => {
  for (const kind of ["carry", "resize"] as const) {
    const m = await mount();
    if (kind === "carry") {
      const from = m.at("news", "top"), t = m.at("threads", "left");
      await pointer(m.grip("news"), "pointerdown", from.x, from.y);
      await pointer(m.grip("news"), "pointermove", t.x, t.y);
      assert.deepEqual(lifted(m), ["news"], "vacuity: carried");
    } else {
      const from = m.at("news", "corner"), to = m.cell(3, 10);
      await pointer(m.corner("news"), "pointerdown", from.x, from.y);
      await pointer(m.corner("news"), "pointermove", to.x, to.y);
      assert.equal(m.area("news"), "2,6,3,8", "vacuity: resizing");
    }
    await m.sync((l) => setFolded(l, "boards", true));
    assert.equal(m.card("boards").dataset.folded, "true", `${kind}: the account's layout is drawn`);
    assert.deepEqual(lifted(m), [], `${kind}: nothing lifted`);
    assert.equal(m.host.querySelector("[data-home-target]") === null, true, `${kind}: no cells drawn stronger`);
    assert.match(m.area("news"), /,1,6$/, `${kind}: news drawn as saved`);
    await pointer(doc.documentElement, "pointerup", 20, 1900);
    assert.equal(m.box.writes, 0, `${kind}: the release writes nothing`);
    await m.unmount();
  }
});

test("Review Focus 5: a card saved 3 wide on two columns shows as the whole line, keeps its 3 when another card moves, and keeps it when only its rows change; a width change there is saved", async () => {
  const m = await mount({ cols: 2, layout: setSize(productLayout(), "news", 3, null) });
  assert.match(m.area("news"), /^1,\d+,2,\d+$/, "on two columns: the whole line");
  await key(m.grip("threads"), "Home");
  assert.equal(m.order()[0], "threads", "vacuity: another card moved");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.w, 3, "its saved width is untouched");
  await key(m.corner("news"), "ArrowDown");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.h, 7, "vacuity: its rows changed");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.w, 3, "…and its width is still 3");
  await key(m.corner("news"), "ArrowRight");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.w, 3, "wider than the line is nothing to do: still 3");
  await key(m.corner("news"), "ArrowLeft");
  assert.equal(m.box.layout.find((p) => p.id === "news")!.w, 1, "resized THERE: what was done is saved");
  await m.unmount();
});

test("Done leaves Edit layout: no grips, no inert bodies, the Edit layout button back", async () => {
  const m = await mount();
  await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
  assert.ok(m.host.querySelector("[data-card-controls]") === null, "no card controls");
  assert.ok(m.host.querySelector("[inert]") === null, "no inert body");
  assert.ok([...m.host.querySelectorAll("button")].some((b) => b.textContent === "Edit layout"));
  await m.unmount();
});

test("normal use: every card with a title line folds from its quiet caret and opens again; restart: the fold is in the stored layout", async () => {
  const m = await mount();
  await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
  const caret = () => m.card("threads").querySelector<HTMLElement>('[aria-label="Fold Active threads"], [aria-label="Open Active threads"]')!;
  assert.equal(caret().getAttribute("aria-expanded"), "true");
  await click(caret());
  await wait(20);
  assert.equal(m.card("threads").dataset.folded, "true");
  assert.equal(caret().getAttribute("aria-expanded"), "false");
  assert.match(serializeLayout(m.box.layout), /threads\.F/, "remembered like the rest of the layout");
  assert.equal(m.box.saves, 1, "and sent to the account at once (no Done in normal use): a reload cannot bring the older copy back");
  await click(caret());
  assert.equal(m.card("threads").dataset.folded, undefined);
  assert.ok(m.card("boards").querySelector('[aria-label="Fold Leaderboard"]'), "the Leaderboard's own header carries it");
  await m.unmount();
});

// ── after the review (round 8, task 98) ──────────────────────────────────────────────────────
const active = () => doc.activeElement as HTMLElement | null;
// 🔴 Never put a DOM node in an assertion's actual/expected: a failure makes the test reporter
// inspect the jsdom graph without bound (four runs grew to the 8 GB cap in ~17 s each, 2026-11-20).
// Compare identity, and say what each one is in a few words.
const what = (e: Element | null | undefined): string => {
  if (!e) return String(e);
  const ctl = e.getAttribute("data-ctl"), label = e.getAttribute("aria-label"), card = e.closest("[data-widget]")?.getAttribute("data-widget");
  return `<${e.tagName.toLowerCase()}${ctl ? ` data-ctl=${ctl}` : ""}${label ? ` "${label}"` : ""}>${card ? ` in ${card}` : ""}`;
};
const same = (a: Element | null | undefined, b: Element | null | undefined, msg: string) => assert.ok(a === b, `${msg} — got ${what(a)}, wanted ${what(b)}`);
const caretOf = (m: Awaited<ReturnType<typeof mount>>, id: string) => m.card(id).querySelector<HTMLElement>("[data-fold]");
const lifted = (m: Awaited<ReturnType<typeof mount>>) => [...m.host.querySelectorAll<HTMLElement>("[data-widget]")]
  .filter((e) => e.hasAttribute("data-lifted") || String(e.style.translate || "") !== "" || String(e.style.background || "") !== "")
  .map((e) => e.dataset.widget);

test("review 1: keyboard focus survives a fold and an open on EVERY card — the Leaderboard and the own card (signed in and out) included: the same control, still focused", async () => {
  for (const signedIn of [false, true]) {
    const m = await mount({ variant: "grid", signedIn, editing: false, highlights: true });
    const ids = [...m.host.querySelectorAll<HTMLElement>("[data-widget]")].map((e) => e.dataset.widget!);
    assert.deepEqual(ids, ["me", "status", "vods", "threads", "highlights", "boards", "news"], "vacuity: every card, the own card first");
    for (const id of ids) {
      const c = caretOf(m, id);
      assert.ok(c, `${id}: a fold control`);
      c.focus();
      same(active(), c, `${id}: vacuity, focused`);
      await click(c);
      await wait(20);
      assert.equal(m.card(id).dataset.folded, "true", `${id}: folded`);
      same(active(), c, `${id} (signed ${signedIn ? "in" : "out"}): focus is on the control that opens it again`);
      assert.equal(c.getAttribute("aria-expanded"), "false");
      same(caretOf(m, id), c, `${id}: one element in both states`);
      await click(c);
      await wait(20);
      assert.equal(m.card(id).dataset.folded, undefined, `${id}: open again`);
      same(active(), c, `${id}: and focus is still on it`);
    }
    await m.unmount();
  }
});

test("review 2: one gesture at a time — a second finger on another card's grip mid-carry is ignored, and the carried card is set down at its release", async () => {
  const m = await mount();
  const from = m.at("news", "top"), t = m.at("threads", "left"), th = m.at("threads", "top");
  await pointer(m.grip("news"), "pointerdown", from.x, from.y);
  await pointer(m.grip("news"), "pointermove", t.x, t.y);
  assert.deepEqual(lifted(m), ["news"], "vacuity: carrying news");
  await act(async () => { m.grip("threads").dispatchEvent(new dom.window.PointerEvent("pointerdown", { clientX: th.x, clientY: th.y, pointerId: 2, pointerType: "touch", button: 0, bubbles: true, cancelable: true })); });
  await act(async () => { doc.documentElement.dispatchEvent(new dom.window.PointerEvent("pointermove", { clientX: 20, clientY: 1900, pointerId: 2, pointerType: "touch", bubbles: true })); });
  assert.deepEqual(lifted(m), ["news"], "the second finger carries nothing");
  await pointer(doc.documentElement, "pointerup", t.x, t.y);
  assert.deepEqual(lifted(m), [], "the first release sets news down: no card lifted, no offset left");
  assert.equal(m.box.writes, 1);
  await act(async () => { doc.documentElement.dispatchEvent(new dom.window.PointerEvent("pointerup", { clientX: 20, clientY: 1900, pointerId: 2, pointerType: "touch", bubbles: true })); });
  assert.equal(m.box.writes, 1, "the second finger's release writes nothing");
  assert.deepEqual(lifted(m), []);
  await m.unmount();
});

test("review 2: a long press due DURING a grip drag never takes over — after the release no card is lifted", async () => {
  const m = await mount();
  const body = m.card("threads").querySelector<HTMLElement>("[data-card-body]")!;
  const th = m.at("threads"), from = m.at("news", "top"), t = m.at("threads", "left");
  await act(async () => { body.dispatchEvent(new dom.window.PointerEvent("pointerdown", { clientX: th.x, clientY: th.y, pointerId: 3, pointerType: "touch", button: 0, bubbles: true, cancelable: true })); });
  await pointer(m.grip("news"), "pointerdown", from.x, from.y, "touch");
  await pointer(m.grip("news"), "pointermove", t.x, t.y, "touch");
  await wait(400); // the press on threads would have come due
  assert.deepEqual(lifted(m), ["news"], "threads did not lift");
  await pointer(doc.documentElement, "pointerup", t.x, t.y, "touch");
  assert.deepEqual(lifted(m), [], "nothing left lifted or offset");
  assert.equal(m.box.writes, 1);
  await m.unmount();
});

test("review 3: focus after keyboard and menu moves, resizes, Hide and Add stays on the same card's same control (Hide: the next card's ⋯ button)", async () => {
  const m = await mount();
  const grip = m.grip("news");
  grip.focus();
  for (const k of ["ArrowLeft", "ArrowLeft", "Home", "ArrowRight", "End"]) {
    await key(m.grip("news"), k);
    same(active(), m.grip("news"), `after ${k}: the grip that was pressed`);
  }
  m.corner("news").focus();
  await key(m.corner("news"), "ArrowRight");
  same(active(), m.corner("news"), "after a width step: the corner");
  await key(m.corner("news"), "ArrowDown");
  same(active(), m.corner("news"), "after a rows step: the corner");
  const dots = (id: string) => m.card(id).querySelector<HTMLElement>('[data-ctl="menu"]')!;
  const items = () => [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  for (const entry of ["Move to the top", "Move later", "Pictures", "Fold to its title", "Open card"]) {
    dots("news").focus();
    await click(dots("news"));
    await click(items().find((b) => b.textContent!.includes(entry))!);
    same(active(), dots("news"), `after ⋯ ${entry}: the ⋯ button of the same card`);
  }
  const order = m.order();
  const after = order[order.indexOf("news") + 1]!;
  dots("news").focus();
  await click(dots("news"));
  await click(items().find((b) => b.textContent === "Hide card")!);
  await wait(20);
  assert.ok(!m.order().includes("news"), "vacuity: hidden");
  same(active(), dots(after), `after Hide: the next card's ⋯ button (${after})`);
  const add = m.host.querySelector<HTMLElement>('[data-ctl="add"]')!;
  add.focus();
  await click(add);
  await click(items().find((b) => b.textContent === "News")!);
  same(active(), m.grip("news"), "after Add: the added card's grip");
  await m.unmount();
});

test("review 3: the own card is a card of the grid — its ⋯ moves keep focus on its own ⋯ button", async () => {
  const m = await mount({ variant: "grid", signedIn: true });
  assert.ok(m.card("me").closest("[data-home-grid]"), "vacuity: a cell of the grid, no column beside it");
  const dots = () => m.card("me").querySelector<HTMLElement>('[data-ctl="menu"]')!;
  const items = () => [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  for (const entry of ["Move later", "Move to the top"]) {
    dots().focus();
    await click(dots());
    await click(items().find((b) => b.textContent!.includes(entry))!);
    same(active(), dots(), `after ${entry}`);
  }
  assert.equal(m.order()[0], "me", "vacuity: back first");
  await m.unmount();
});

test("review 4: Done mid-drag ends the gesture at once — the release writes nothing, no card stays lifted, the page scrolls again", async () => {
  const m = await mount();
  const body = m.card("news").querySelector<HTMLElement>("[data-card-body]")!;
  await pointer(body, "pointerdown", 1000, 300, "touch");
  await wait(400);
  await pointer(doc.documentElement, "pointermove", 320, 200, "touch");
  assert.deepEqual(lifted(m), ["news"], "vacuity: carried");
  await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
  assert.deepEqual(lifted(m), [], "Done set it down at once");
  const t = new dom.window.Event("touchmove", { cancelable: true });
  dom.window.dispatchEvent(t);
  assert.equal(t.defaultPrevented, false, "the touchmove block is gone");
  await pointer(doc.documentElement, "pointerup", 320, 200, "touch");
  assert.equal(m.box.writes, 0, "the release after Done writes nothing");
  await m.unmount();
});

test("review 4: unmounted mid-drag (another tab), nothing is left on the window: a later release writes nothing and throws nothing", async () => {
  const m = await mount();
  await pointer(m.grip("news"), "pointerdown", 1000, 120);
  await pointer(m.grip("news"), "pointermove", 320, 200);
  await m.unmount();
  await pointer(doc.documentElement, "pointermove", 20, 20);
  await pointer(doc.documentElement, "pointerup", 20, 20);
  assert.equal(m.box.writes, 0);
});

test("review 5: one drag adds the Escape and touchcancel listeners once — not once per render or per change of where it lands", async () => {
  const m = await mount();
  const adds: string[] = [];
  const real = dom.window.addEventListener.bind(dom.window);
  (dom.window as unknown as { addEventListener: unknown }).addEventListener = (t: string, ...rest: unknown[]) => { adds.push(t); return (real as (...a: unknown[]) => void)(t, ...rest); };
  try {
    const g = m.grip("news");
    await pointer(g, "pointerdown", 1000, 120);
    for (const [x, y] of [[320, 200], [20, 1000], [320, 200], [620, 200], [20, 20]]) await pointer(g, "pointermove", x!, y!);
    await pointer(doc.documentElement, "pointerup", 20, 20);
  } finally {
    (dom.window as unknown as { addEventListener: unknown }).addEventListener = real;
  }
  const count = (t: string) => adds.filter((a) => a === t).length;
  assert.equal(count("keydown"), 1, `Escape listener added once: ${adds.join(",")}`);
  assert.equal(count("touchcancel"), 0, "the stolen-touch listener stays from mount, never re-added");
  assert.equal(count("pointermove"), 1, "the gesture's own move listener once");
  await m.unmount();
});

test("review 6/7: signed out in Edit layout the sign-in button works (never inert); under Low power the lift's and the caret's CSS transitions are off too", async () => {
  const m = await mount({ variant: "grid", signedIn: false });
  const a = m.card("me").querySelector<HTMLElement>('a[href="/auth/signin"]');
  assert.ok(a, "vacuity: the button is there in Edit layout");
  assert.ok(a.closest("[inert]") === null, "and it is not inert");
  assert.match(m.card("status").className, /transition-\[scale\]/, "vacuity: motion on, the lift transitions");
  await m.unmount();
  localStorage.setItem("chatStyle_lowPower", "1");
  try {
    const n = await mount({ variant: "grid", signedIn: false, editing: false });
    assert.doesNotMatch(n.card("status").className, /transition-/, "Low power: no lift transition");
    assert.doesNotMatch(caretOf(n, "status")!.innerHTML, /transition-/, "Low power: no caret turn");
    await n.unmount();
  } finally {
    localStorage.removeItem("chatStyle_lowPower");
  }
});

// ── after the second review (round 8, task 98) ───────────────────────────────────────────────
/** A field or a button elsewhere in the document (the chat box beside Home; any other control). */
const elsewhere = (tag: "textarea" | "button") => { const e = doc.createElement(tag); doc.body.appendChild(e); e.focus(); return e; };

test("second review 1: a key that changes nothing arms no focus-back — a later poll or a layout from the account never pulls focus out of the chat box (or off any other control)", async () => {
  const cases: [string, "grip" | "corner", string, string[]][] = [
    ["status", "grip", "Home", []], ["status", "grip", "ArrowLeft", []], ["status", "grip", "ArrowUp", []],
    ["news", "grip", "End", []], ["news", "grip", "ArrowRight", []], ["news", "grip", "ArrowDown", []],
    // A corner already the whole line; rows at the smallest (each made by real presses first);
    // a card without a list has no rows.
    ["boards", "corner", "ArrowRight", ["ArrowRight", "ArrowRight", "ArrowRight"]], ["news", "corner", "ArrowUp", ["ArrowUp", "ArrowUp", "ArrowUp"]],
    ["status", "corner", "ArrowDown", []],
  ];
  for (const into of ["textarea", "button"] as const) {
    for (const [id, ctl, k, first] of cases) {
      const m = await mount();
      const el = () => (ctl === "grip" ? m.grip(id) : m.corner(id));
      el().focus();
      for (const f of first) await key(el(), f);
      if (first.length) await wait(450); // the real presses' own focus-back has lapsed
      // Pressed twice: the first press changes the spoken line ("" → "Status: 1 of 5"), and that
      // re-render (focus still on the control) settles it at once; the second press changes nothing.
      const before = serializeLayout(m.box.layout);
      await key(el(), k);
      await key(el(), k);
      assert.equal(serializeLayout(m.box.layout), before, `vacuity: ${id} ${ctl} ${k} changed nothing`);
      const other = elsewhere(into);
      same(active(), other, "vacuity: focus is elsewhere");
      await m.poll();
      await m.sync((l) => setFolded(l, "boards", true));
      assert.equal(m.card("boards").dataset.folded, "true", "vacuity: the account's layout was drawn");
      same(active(), other, `${id} ${ctl} ${k}, then the ${into}: a poll and the account's layout leave focus there`);
      other.remove();
      await m.unmount();
    }
  }
});

test("second review 1: a Hide whose fade never finishes (a hidden tab; Done inside the fade) leaves nothing armed — the account's layout hiding that card does not move focus", async () => {
  holdFades = true;
  try {
    for (const done of [false, true]) {
      for (const into of ["textarea", "button"] as const) {
        const m = await mount();
        const dots = (id: string) => m.card(id).querySelector<HTMLElement>('[data-ctl="menu"]')!;
        dots("news").focus();
        await click(dots("news"));
        await click([...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((b) => b.textContent === "Hide card")!);
        assert.ok(m.order().includes("news"), "vacuity: the fade has not finished, the card is still there");
        if (done) {
          await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Done")!);
          await click([...m.host.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Edit layout")!);
        }
        const other = elsewhere(into);
        if (into === "button") await wait(450); // a control that is not a text field: the action's moment has passed
        await m.sync((l) => hideWidget(l, "news"));
        await m.poll();
        assert.ok(!m.order().includes("news"), "vacuity: the account's layout took the card away");
        same(active(), other, `Hide${done ? ", Done" : ""}, then the ${into}: focus stays there`);
        other.remove();
        await m.unmount();
      }
    }
  } finally {
    holdFades = false;
  }
});

test("second review 2: the own card carried (grip and long press) — the lifted card follows the pointer after every re-arrangement, and the release glides from where it was drawn", async () => {
  for (const how of ["grip", "long press"] as const) {
    const m = await mount({ variant: "grid", signedIn: true });
    assert.equal(m.order()[0], "me", "vacuity: the own card is first");
    const type = how === "grip" ? "mouse" : "touch";
    const grab = how === "grip" ? m.at("me", "top") : m.at("me");
    const p0 = m.card("me").getBoundingClientRect(); // where the card is when it is taken
    if (how === "grip") {
      await pointer(m.grip("me"), "pointerdown", grab.x, grab.y);
      await pointer(m.grip("me"), "pointermove", grab.x + 10, grab.y + 10);
    } else {
      await pointer(m.card("me").querySelector<HTMLElement>("[data-card-body]")!, "pointerdown", grab.x, grab.y, "touch");
      await wait(400);
    }
    assert.deepEqual(lifted(m), ["me"], `${how}: vacuity, lifted`);
    const under = (x: number, y: number, at: string) => {
      const me = m.card("me");
      assert.ok(me.hasAttribute("data-lifted"), `${how} ${at}: the own card in the page is the lifted one`);
      assert.deepEqual(lifted(m), ["me"], `${how} ${at}: and no other`);
      const r = me.getBoundingClientRect();
      assert.equal(`${Math.round(r.left)},${Math.round(r.top)}`, `${Math.round(x - (grab.x - p0.left))},${Math.round(y - (grab.y - p0.top))}`, `${how} ${at}: the grabbed point stays under the pointer`);
    };
    const v = m.at("vods", "right");
    await pointer(doc.documentElement, "pointermove", v.x, v.y, type); // over vods' right half: after it
    assert.ok(m.order().indexOf("me") > m.order().indexOf("vods"), `${how}: vacuity, it moved on`);
    under(v.x, v.y, "after VODs");
    await pointer(doc.documentElement, "pointermove", 20, 1900, type); // below every card: after the last
    assert.equal(m.order().at(-1), "me", `${how}: vacuity, it made its way to the end`);
    under(20, 1900, "at the end");
    anims.length = 0;
    const drawn = m.card("me").getBoundingClientRect();
    await pointer(doc.documentElement, "pointerup", 20, 1900, type);
    assert.deepEqual(lifted(m), [], `${how}: set down, nothing lifted or offset`);
    assert.equal(m.box.writes, 1, `${how}: one write`);
    const r = m.card("me").getBoundingClientRect();
    const glide = anims.find((a) => a.id === "me" && a.frames[0] && "translate" in a.frames[0]);
    assert.ok(glide, `${how}: the own card glides into its place: ${anims.map((a) => a.id)}`);
    assert.equal(glide.frames[0]!.translate, `${drawn.left - r.left}px ${drawn.top - r.top}px`, `${how}: from where it was drawn, never from the corner`);
    await m.unmount();
  }
});

test("second review 4: the drop boxes are read again when a card appears mid-drag — the drop is judged against where the cards are now", async () => {
  const m = await mount();
  const g = m.grip("news");
  const from = m.at("news", "top");
  await pointer(g, "pointerdown", from.x, from.y);
  await pointer(g, "pointermove", 20, 1900); // below every card: after the last (news already is)
  await pointer(g, "pointermove", 30, 1900); // the same answer: the boxes are read now, and kept
  assert.deepEqual(lifted(m), ["news"], "vacuity: carried");
  await m.poll({ highlights: m.pinned }); // a card appears: Highlights, after Active threads
  assert.deepEqual(m.order(), ["status", "vods", "threads", "highlights", "boards", "news"], "vacuity: it appeared");
  const h = m.at("highlights", "left");
  await pointer(g, "pointermove", h.x, h.y);
  assert.deepEqual(m.order(), ["status", "vods", "threads", "news", "highlights", "boards"], "before Highlights, where it is now");
  await pointer(doc.documentElement, "pointerup", h.x, h.y);
  assert.equal(m.box.writes, 1);
  await m.unmount();
});

test("second review 3: the account's Low power arriving (bb:settings-hydrated) turns the lift's and the caret's CSS transitions off at once", async () => {
  const m = await mount({ variant: "grid", signedIn: false, editing: false });
  assert.match(m.card("status").className, /transition-\[scale\]/, "vacuity: motion on");
  try {
    localStorage.setItem("chatStyle_lowPower", "1"); // what the settings sync writes, then it says so
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event("bb:settings-hydrated")); });
    assert.doesNotMatch(m.card("status").className, /transition-/, "no lift transition");
    assert.doesNotMatch(caretOf(m, "status")!.innerHTML, /transition-/, "no caret turn");
  } finally {
    localStorage.removeItem("chatStyle_lowPower");
  }
  await m.unmount();
});

test("the own card in Edit layout: one row taller than in use (its frame and controls), and that row is never saved — ↓ on its corner saves one row more than its sections need", async () => {
  const { meRows } = await import("./cardRows.ts");
  const m = await mount({ variant: "grid", signedIn: true });
  const half = meRows({ stats: true, status: true, account: "half" });
  assert.match(m.area("me"), new RegExp(`,${half + 1}$`), "drawn with the extra row");
  await key(m.corner("me"), "ArrowDown");
  assert.equal(m.box.layout.find((p) => p.id === "me")!.h, half + 1, "saved: its sections' rows + 1");
  await key(m.corner("me"), "ArrowUp");
  await key(m.corner("me"), "ArrowUp");
  assert.equal(m.box.layout.find((p) => p.id === "me")!.h, half - 1, "two up: one under what its sections need (one gives way)");
  await m.unmount();
});

// ── after the review (task 102) ─────────────────────────────────────────────────────────────
test("after the review: a corner drag follows the pane scrolling under it — the cell under the pointer is read where the grid is NOW", async () => {
  const m = await mount();
  assert.equal(m.area("news"), "2,3,1,6", "vacuity");
  const c = m.corner("news");
  const from = m.at("news", "corner");
  await pointer(c, "pointerdown", from.x, from.y);
  await pointer(c, "pointermove", from.x, from.y + 6);
  m.scroll(2 * 58); // two rows scrolled away under a still pointer
  await pointer(c, "pointermove", from.x, from.y + 7);
  assert.match(m.area("news"), /,8$/, "two rows taller: the pointer is now over the cell two rows further down the grid");
  await pointer(c, "pointerup", from.x, from.y + 7);
  assert.equal(m.box.layout.find((p) => p.id === "news")!.h, 8);
  await m.unmount();
});

test("after the review: a corner drag that ends at the size the card had writes nothing", async () => {
  const m = await mount();
  const c = m.corner("news");
  const from = m.at("news", "corner");
  await pointer(c, "pointerdown", from.x, from.y);
  const away = m.cell(3, 10);
  await pointer(c, "pointermove", away.x, away.y);
  assert.match(m.area("news"), /,3,8$/, "vacuity: resized while held");
  await pointer(c, "pointermove", from.x, from.y);
  await pointer(c, "pointerup", from.x, from.y);
  assert.equal(m.box.writes, 0, "back where it started: nothing written");
  await m.unmount();
});

test("after the review: a picker whose card goes away closes, and does not come back by itself when the card returns", async () => {
  const m = await mount();
  const c = m.corner("news");
  await click(c);
  assert.ok(doc.querySelector("[data-cell-picker]"), "vacuity: open");
  const news = (data as { news: unknown[] }).news;
  await m.poll({ news: [] });
  assert.ok(!m.order().includes("news"), "vacuity: the card went away");
  assert.equal(doc.querySelector("[data-cell-picker]"), null, "its picker closed");
  await m.poll({ news });
  assert.ok(m.order().includes("news"), "vacuity: the card is back");
  assert.equal(doc.querySelector("[data-cell-picker]"), null, "the picker did not come back by itself");
  await m.unmount();
});

test("after the review: the grip and the corner are named, not explained — 'Move News', 'Resize News', no title text", async () => {
  const m = await mount();
  assert.equal(m.grip("news").getAttribute("aria-label"), "Move News");
  assert.equal(m.corner("news").getAttribute("aria-label"), "Resize News");
  assert.equal(m.grip("news").hasAttribute("title"), false);
  assert.equal(m.corner("news").hasAttribute("title"), false);
  await m.unmount();
});
