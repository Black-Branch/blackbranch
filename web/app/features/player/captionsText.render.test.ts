// The subtitles' text options, mounted for real: the CC menu's Size, Weight and Align rows (under
// Font, in the desktop menu and the phone's sheet), the size the corner and the Size row share, the
// corner's visible mark, and a drag on our own player that outlives the rows it began on.
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=3G node --test app/features/player/captionsText.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
Object.defineProperty(dom.window, "innerHeight", { value: 900, configurable: true });
// jsdom lays nothing out: every box is the player's picture size, 800 × 450.
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { get: () => 800, configurable: true });
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { get: () => 450, configurable: true });
Object.assign(dom.window.HTMLElement.prototype, { setPointerCapture() {}, hasPointerCapture: () => false, releasePointerCapture() {} });
let narrow = false;
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
  matches: narrow && q.includes("max-width"), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
});
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(globalThis as unknown as { fetch: unknown }).fetch = async () => new Response("{}", { status: 401 });
Object.assign(globalThis, { CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });
(globalThis as unknown as { WebSocket: unknown }).WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  readyState = 0; onopen = null; onclose = null; onerror = null; onmessage = null;
  close() { this.readyState = 3; }
};

const { CaptionsOverlay, CaptionsBarControl } = await import("./Captions.tsx");
const { receiveCaptions, resetCaptions } = await import("../../lib/captions.ts");
const { createRoot } = await import("react-dom/client");

const doc = dom.window.document;
const ls = dom.window.localStorage;
const e = React.createElement;

function mount(el: React.ReactElement) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    first: act(async () => { root.render(el); }),
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
const pointer = (el: Element, type: string, x: number, y: number, buttons = 1) => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent(type, { pointerId: 1, button: 0, buttons, clientX: x, clientY: y, pointerType: "mouse", bubbles: true }));
});
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

ls.setItem("chatStyle_captionsOn", "1");
// Our player keeps the difference from its measured delay: a minus as large as it goes is no delay.
ls.setItem("chatStyle_captionsDelay", JSON.stringify({ native: -60 }));
const say = (id: string, w: string) => {
  const now = Date.now();
  receiveCaptions({ type: "captions", now, events: [{ kind: "add", src: "mic", id, w, a: now - 400, b: now - 300 }] }, now);
};

test("a drag on our own player whose rows all go mid-drag still ends when the button is let go", async () => {
  say("m1", "hello");
  const m = mount(e(CaptionsOverlay, { player: { source: "native", mode: null }, playing: true }));
  await m.first;
  try {
    await tick();
    const frame = () => m.host.querySelector<HTMLElement>('[role="group"][aria-label="Subtitles"]');
    assert.ok(frame(), "vacuity: the frame takes the pointer while rows show");
    const f = frame()!;
    await pointer(f, "pointerdown", 400, 400);
    await pointer(f, "pointermove", 420, 380);
    // Every row goes (a pause in speech) while the button is held, then the button is let go.
    await act(async () => { resetCaptions(); });
    await tick();
    await pointer(f, "pointerup", 420, 380, 0);
    // Words come back; a plain mouse move over the window, no button held.
    say("m2", "again");
    await tick();
    const before = f.style.transform;
    await pointer(f, "pointermove", 600, 200, 0);
    assert.equal(f.style.transform, before, "a move with no button held does not move the window");
    assert.equal(f.style.transform, "", "the window is back in place, not held by a gesture");
  } finally {
    await m.unmount();
    act(() => { resetCaptions(); });
  }
});

// ── The menu ──
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name) ?? null;
const labels = (root: ParentNode) => [...root.querySelectorAll("span[title]")].map((s) => s.getAttribute("title"));
const pick = (root: ParentNode, name: string, value: string) => act(async () => {
  const sel = root.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
  sel.value = value;
  sel.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
});
const menu = () => doc.querySelector<HTMLElement>('[aria-label="Subtitles menu"]')!;
const sizeShown = (root: ParentNode) => button(root, "Smaller")!.parentElement!.querySelector("span")!.textContent;
const storedSize = () => JSON.parse(ls.getItem("bb_captions_geom") ?? "null")?.size as number | undefined;
const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 1e-9;
const TEXT_ROWS = ["Font", "Size", "Weight", "Align"];

/** A twitch embed's window over an 800 × 450 picture, with its CC control. */
async function embed() {
  ls.setItem("chatStyle_captionsDelay", JSON.stringify({ twitch: 0 }));
  say("t1", "hello");
  const m = mount(e("div", null, e(CaptionsBarControl), e(CaptionsOverlay, { player: { source: "twitch", mode: null }, playing: true })));
  await m.first;
  await tick();
  await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
  return m;
}
const rowsBox = (root: ParentNode) => root.querySelector<HTMLElement>('[class*="group/caption"] > div[style*="font-family"]')!;

test("the menu: Size, Weight and Align under Font; Size steps the text within its limits and writes the size the corner writes", async () => {
  const m = await embed();
  try {
    const order = labels(menu());
    const at = order.indexOf("Font");
    assert.deepEqual(order.slice(at, at + 4), TEXT_ROWS, `rows: ${order.join(", ")}`);
    // The default window on an 800 px picture: 19.2 px text, 100 %.
    assert.equal(sizeShown(menu()), "100%");
    assert.equal(rowsBox(m.host).style.fontSize, "19.2px");
    await click(button(menu(), "Smaller")!);
    assert.equal(sizeShown(menu()), "75%");
    assert.ok(near(storedSize(), 14.4 / 800), `the window's own size is written: ${storedSize()}`);
    assert.ok(Math.abs(Number.parseFloat(rowsBox(m.host).style.fontSize) - 14.4) < 1e-6, "the window draws it");
    assert.equal(button(menu(), "Smaller")!.disabled, true, "50 % would be under 12 px");
    for (let i = 0; i < 4; i++) await click(button(menu(), "Larger")!);
    assert.equal(sizeShown(menu()), "200%");
    assert.ok(Math.abs(Number.parseFloat(rowsBox(m.host).style.fontSize) - 38.4) < 1e-6);
    assert.equal(button(menu(), "Larger")!.disabled, true, "the largest step");

    // The corner writes the same size, and the row shows its nearest step.
    await click(button(menu(), "Reset")!);
    assert.equal(sizeShown(menu()), "100%", "Reset puts the default size back");
    await click(button(menu(), "Move and resize")!);
    const corner = m.host.querySelector('[data-grip="corner"]')!;
    assert.ok(m.host.querySelector("[data-corner-mark]"), "the corner has a visible mark while the frame shows");
    const f = m.host.querySelector('[class*="group/caption"]')!;
    await pointer(corner, "pointerdown", 600, 300);
    await pointer(f, "pointermove", 600, 300 - 0.3 * 2 * 1.28 * 19.2);
    await pointer(f, "pointerup", 600, 300 - 0.3 * 2 * 1.28 * 19.2, 0);
    assert.ok(near(storedSize(), (1.3 * 19.2) / 800), `the corner scaled the text by 1.3: ${storedSize()}`);
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    assert.equal(sizeShown(menu()), "125%", "130 % shows its nearest step");
    await click(button(menu(), "Larger")!);
    assert.ok(near(storedSize(), (1.5 * 19.2) / 800), "a step on from it is 150 % of the default");
  } finally {
    await m.unmount();
    ls.removeItem("bb_captions_geom");
  }
});

test("Weight and Align: Semibold and Left by default, reaching the rows; Reset puts them back", async () => {
  const m = await embed();
  try {
    await click(button(menu(), "Reset")!);
    ls.setItem("chatStyle_captionsDelay", JSON.stringify({ twitch: 0 }));
    await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_captionsDelay" })); });
    await tick();
    const weight = () => menu().querySelector<HTMLSelectElement>('select[aria-label="Weight"]')!;
    assert.deepEqual([...weight().options].map((o) => o.textContent), ["Regular", "Semibold", "Bold"], "Fira Sans has all three");
    assert.equal(weight().value, "600");
    assert.equal(rowsBox(m.host).style.fontWeight, "600");
    assert.match(rowsBox(m.host).className, /items-start/);
    await pick(menu(), "Weight", "700");
    await pick(menu(), "Align", "center");
    assert.equal(rowsBox(m.host).style.fontWeight, "700");
    assert.match(rowsBox(m.host).className, /items-center/);
    assert.equal(ls.getItem("chatStyle_captionsWeight"), "700");
    assert.equal(ls.getItem("chatStyle_captionsAlign"), "center");
    // A face without semibold offers only what it has.
    await pick(menu(), "Font", "var(--font-inter)");
    assert.deepEqual([...weight().options].map((o) => o.textContent), ["Regular", "Bold"]);
    await click(button(menu(), "Reset")!);
    assert.equal(ls.getItem("chatStyle_captionsWeight"), "600");
    assert.equal(ls.getItem("chatStyle_captionsAlign"), "left");
    assert.equal(rowsBox(m.host).style.fontWeight, "600");
    assert.match(rowsBox(m.host).className, /items-start/);
  } finally {
    await m.unmount();
  }
});

test("popped out, Size is still in the menu and the Subtitles window's text follows it", async () => {
  const m = await embed();
  try {
    await click(button(menu(), "Pop out")!);
    const win = doc.querySelector<HTMLElement>('[role="dialog"][aria-label="Subtitles"]')!;
    const text = () => win.querySelector<HTMLElement>('div[style*="font-family"]')!.style.fontSize;
    // 800 px wide: the default proportion of text to column (2.4 % of a half-wide column) is 38.4 px.
    assert.equal(text(), "38.4px");
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    await click(button(menu(), "Larger")!);
    assert.equal(text(), "48px", "125 %");
  } finally {
    await m.unmount();
    ls.removeItem("bb_captions_geom");
  }
});

test("the phone's sheet has the same rows in the same order", async () => {
  narrow = true;
  say("t2", "hello");
  const m = mount(e(CaptionsBarControl));
  await m.first;
  try {
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    const sheet = doc.querySelector<HTMLElement>('[role="dialog"][aria-label="Subtitles"]')!;
    const order = labels(sheet);
    const at = order.indexOf("Font");
    assert.deepEqual(order.slice(at, at + 4), TEXT_ROWS, `rows: ${order.join(", ")}`);
    assert.ok(button(sheet, "Larger") && button(sheet, "Smaller"));
  } finally {
    await m.unmount();
    narrow = false;
  }
});
