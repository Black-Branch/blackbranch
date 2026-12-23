// The subtitles' look, mounted for real: the CC menu's rows, the popped-out Subtitles window and
// the browser pop-out page.
// - The Subtitles window may be dragged down to a row of text and its band, and its browser pop-out
//   opens at that size; every other floating window keeps its 260 × 200 floor.
// - Another speaker's color: a row in the menu once that speaker's words have shown, reaching their
//   rows; Reset puts the default back.
// - Background: its own opacity, reaching the window and the pop-out page, not the Transparency switch's.
// - The phone's sheet holds the same rows.
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=3G node --test app/features/player/captionsLook.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
Object.defineProperty(dom.window, "innerHeight", { value: 900, configurable: true });
// jsdom lays nothing out: every box is the player's picture size, so the rows are drawn.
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
// The pop-out page opens a caption feed of its own: a socket that never connects.
(globalThis as unknown as { WebSocket: unknown }).WebSocket = class {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  readyState = 0; onopen = null; onclose = null; onerror = null; onmessage = null;
  close() { this.readyState = 3; }
};

const { CaptionsOverlay, CaptionsBarControl, CaptionsPopout, fillFont } = await import("./Captions.tsx");
const { Window } = await import("@/app/components/chrome/Window");
const { receiveCaptions } = await import("../../lib/captions.ts");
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
    render: (x: React.ReactElement) => act(async () => { root.render(x); }),
    first: act(async () => { root.render(el); }),
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const pointer = (el: Element, type: string, x: number, y: number) => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent(type, { pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y, pointerType: "mouse", bubbles: true }));
});
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name) ?? null;
const dialog = (name: string) => doc.querySelector<HTMLElement>(`[role="dialog"][aria-label="${name}"]`);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const setColor = (row: Element, hex: string) => act(async () => {
  const input = row.querySelector<HTMLInputElement>('input[type="text"]')!;
  const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  set.call(input, hex);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
});
const rowOf = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("span[title]")].find((s) => s.getAttribute("title") === label)?.parentElement ?? null;

/** Drag a floating window's south-east corner far up and left: it stops at its floor. */
async function shrink(dlg: HTMLElement): Promise<{ w: string; h: string }> {
  const grip = dlg.querySelector('[data-corner="se"]')!;
  await pointer(grip, "pointerdown", 600, 600);
  await pointer(grip, "pointermove", -2000, -2000);
  await pointer(grip, "pointerup", -2000, -2000);
  return { w: dlg.style.width, h: dlg.style.height };
}

// A twitch embed with no delay of the person's own: the words show as they fall due.
ls.setItem("chatStyle_captionsOn", "1");
ls.setItem("chatStyle_captionsDelay", JSON.stringify({ twitch: 0 }));
const now = Date.now();
const word = (src: string, id: string, w: string) => ({ kind: "add" as const, src, id, w, a: now - 400, b: now - 300 });
receiveCaptions({ type: "captions", now, events: [
  { kind: "sources", list: [{ src: "discord", label: "Guest" }] },
  word("mic", "m1", "hello"), word("discord", "d1", "howdy"),
] }, now);

test("another floating window keeps its 260 × 200 floor", async () => {
  const m = mount(e(Window, { presentation: "floating", name: "Library", title: "Library", onClose: () => {}, defaultSize: { w: 480, h: 400 }, children: e("div") }));
  await m.first;
  assert.deepEqual(await shrink(dialog("Library")!), { w: "260px", h: "200px" });
  await m.unmount();
});

test("the menu's rows, a speaker's color, the popped-out window's size and Background", async () => {
  const m = mount(e("div", null,
    e(CaptionsBarControl),
    e(CaptionsOverlay, { player: { source: "twitch", mode: null }, playing: true })));
  await m.first;
  try { await menuAndWindow(m); } finally { await m.unmount(); }
});

async function menuAndWindow(m: ReturnType<typeof mount>) {
  await tick();
  // The rows are drawn, the guest's in the default guest color.
  const guestRow = () => doc.querySelector('[role="img"][aria-label="Guest"]')?.closest("div") ?? null;
  assert.ok(guestRow(), "the guest's row is drawn");
  assert.equal(guestRow()!.style.color, "rgb(255, 209, 143)", "the default guest color");

  await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
  const menu = () => doc.querySelector('[aria-label="Subtitles menu"]')!;
  assert.ok(rowOf(menu(), "Guest"), "a speaker who spoke has a color row");
  assert.equal(rowOf(menu(), "Video"), null, "a speaker who has not spoken has none");
  assert.equal(rowOf(menu(), "Background"), null, "Background shows only while popped out");

  await setColor(rowOf(menu(), "Guest")!, "#00ff00");
  assert.equal(guestRow()!.style.color, "rgb(0, 255, 0)", "the guest's color reaches the guest's rows");
  await click(button(menu(), "Reset")!);
  // Reset also puts the delay back to Auto, which holds the words back here: no delay again.
  ls.setItem("chatStyle_captionsDelay", JSON.stringify({ twitch: 0 }));
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_captionsDelay" })); });
  await tick();
  assert.equal(guestRow()!.style.color, "rgb(255, 209, 143)", "Reset restores the default");

  // Popped out into the site's window: it goes down to its own floor, well below 260 × 200.
  await click(button(menu(), "Pop out")!);
  const win = dialog("Subtitles")!;
  assert.ok(win, "the Subtitles window is open");
  assert.match(win.style.getPropertyValue("--glass-bg"), / 82%, transparent/, "Background's default");
  ls.setItem("theme_transparencyOn", "0");
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "theme_transparencyOn" })); });
  await tick();
  assert.match(win.style.getPropertyValue("--glass-bg"), / 82%, transparent/, "the Transparency switch does not move it");
  assert.equal(win.style.getPropertyValue("--glass-filter"), "none");

  await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
  const slider = menu().querySelector<HTMLInputElement>('input[type="range"][aria-label="Background"]');
  assert.ok(slider, "Background shows while popped out");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    set.call(slider, "0");
    slider!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.match(win.style.getPropertyValue("--glass-bg"), / 0%, transparent/, "Background reaches the window");

  assert.deepEqual(await shrink(win), { w: "160px", h: "72px" });
  const opened: string[] = [];
  dom.window.open = ((_u: string, _n: string, f: string) => { opened.push(f); return null; }) as typeof dom.window.open;
  await click(button(win, "Open in a new window")!);
  assert.deepEqual(opened, ["popup=yes,width=160,height=72"], "the pop-out opens at the window's own size");
}

test("the pop-out page draws the Background fill over a see-through page", async () => {
  ls.setItem("chatStyle_captionsBg", "35");
  const m = mount(e(CaptionsPopout));
  await m.first;
  try {
    const page = m.host.querySelector<HTMLElement>("[data-captions-popout]")!;
    assert.match(page.style.background, / 35%, transparent/);
    assert.match(m.host.querySelector("style")!.textContent!, /html, body \{ background: transparent/);
  } finally {
    await m.unmount();
    ls.removeItem("chatStyle_captionsBg");
  }
});

test("the pop-out page follows a Background set on the page that opened it (the browser's storage event only)", async () => {
  const m = mount(e(CaptionsPopout));
  await m.first;
  try {
    const page = m.host.querySelector<HTMLElement>("[data-captions-popout]")!;
    assert.match(page.style.background, / 82%, transparent/, "vacuity: the default first");
    ls.setItem("chatStyle_captionsBg", "10");
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key: "chatStyle_captionsBg", newValue: "10" }));
    });
    assert.match(page.style.background, / 10%, transparent/);
  } finally {
    await m.unmount();
    ls.removeItem("chatStyle_captionsBg");
  }
});

test("a row more than the count fits at the default window size; smaller, the text shrinks to the 12 px floor", () => {
  // The default window: 480 wide, its body about 190 tall; two rows at the default proportion.
  const ratio = 0.048;
  const f = fillFont(ratio, 478, 190, 2);
  assert.ok(3 * 1.28 * f + 8 <= 190, `three rows of ${f}px fit`);
  assert.equal(f, ratio * 478, "the width decides at the default size");
  assert.equal(fillFont(ratio, 478, 40, 2), 12);
});

test("the phone's sheet holds the same rows", async () => {
  narrow = true;
  const m = mount(e(CaptionsBarControl));
  await m.first;
  try {
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    const sheet = dialog("Subtitles")!;
    // Still popped out from the test above: Background is there, Pop out is not.
    for (const label of ["Subtitles", "Font", "Color", "Guest", "Shadow", "Box", "Background"]) assert.ok(rowOf(sheet, label), `${label} row`);
    assert.ok(button(sheet, "Reset"), "Reset");
  } finally {
    await m.unmount();
    narrow = false;
  }
});

test("the live menu offers the translated languages only while the server translates", async () => {
  const m = mount(e(CaptionsBarControl));
  await m.first;
  const langs = () => [...(doc.querySelector('[aria-label="Subtitles menu"]')
    ?.querySelector<HTMLSelectElement>('select[aria-label="Language"]')?.options ?? [])].map((o) => o.value);
  try {
    ls.setItem("chatStyle_captionsLang", "de");
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    assert.deepEqual(langs(), [], "no translation: no Language row, only the words as spoken");
    await act(async () => { receiveCaptions({ type: "captions", now: Date.now(), translated: true, events: [] }); });
    assert.deepEqual(langs(), ["en", "es", "pt", "fr", "de"]);
    await act(async () => { receiveCaptions({ type: "captions", now: Date.now(), translated: false, events: [] }); });
    assert.deepEqual(langs(), [], "the prices unset again");
  } finally {
    ls.removeItem("chatStyle_captionsLang");
    await m.unmount();
  }
});

test("the live menu names the install's languages: by default English first and the four, each in its own language; spoken Spanish into English and Italian", async () => {
  const m = mount(e(CaptionsBarControl));
  await m.first;
  const select = () => doc.querySelector('[aria-label="Subtitles menu"]')?.querySelector<HTMLSelectElement>('select[aria-label="Language"]') ?? null;
  const options = () => [...(select()?.options ?? [])].map((o) => [o.value, o.textContent]);
  const frame = (langs?: string[]) => act(async () => { receiveCaptions({ type: "captions", now: Date.now(), translated: true, events: [], ...(langs ? { langs } : {}) }); });
  try {
    await click(m.host.querySelector('button[aria-label="Subtitles"]')!);
    // The owner's site: the frame names the defaults (and an older server names none).
    for (const langs of [["en", "es", "pt", "fr", "de"], undefined]) {
      await frame(langs);
      assert.deepEqual(options(), [["en", "English"], ["es", "Español"], ["pt", "Português"], ["fr", "Français"], ["de", "Deutsch"]]);
      assert.equal(select()!.value, "en", "no pick: the words as spoken");
    }
    await frame(["es", "en", "it"]);
    assert.deepEqual(options(), [["es", "Español"], ["en", "English"], ["it", "Italiano"]]);
    assert.equal(select()!.value, "es", "no pick: the words as spoken, now Spanish");
    ls.setItem("chatStyle_captionsLang", "it");
    await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_captionsLang" })); });
    assert.equal(select()!.value, "it", "a saved Italian pick is kept");
    ls.setItem("chatStyle_captionsLang", "de");
    await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_captionsLang" })); });
    assert.equal(select()!.value, "es", "a saved German pick no longer offered: the words as spoken");
  } finally {
    ls.removeItem("chatStyle_captionsLang");
    await frame(["en", "es", "pt", "fr", "de"]);
    await m.unmount();
  }
});
