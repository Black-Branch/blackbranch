// The CC control on a phone opens the subtitles' sheet, and a second press on the same control closes
// it: the press is the control's own toggle, never also a press outside the sheet (which closed it
// on mousedown, and the click's toggle opened it again).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/player/captionsSheet.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

// A phone's viewport: the narrow query matches.
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
  matches: q.includes("max-width"), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
});
// The control reads the room around it when it opens; the harness does not install this global.
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
const { CaptionsBarControl } = await import("./Captions.tsx");
const { createRoot } = await import("react-dom/client");

const doc = dom.window.document;
const press = (el: Element) => act(async () => {
  el.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true }));
  el.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true }));
  el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
});
const sheet = () => doc.querySelector('[role="dialog"][aria-label="Subtitles"]');

test("a phone: the CC control opens the sheet, and a press on it again closes it", async () => {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(CaptionsBarControl, { past: ["en"] })); });
    const button = host.querySelector('button[aria-label="Subtitles"]');
    assert.ok(button, "the CC control is drawn for a past stream with a kept transcript");
    await press(button!);
    assert.ok(sheet(), "the sheet is open");
    await press(button!);
    assert.equal(sheet(), null, "the same control closes it");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

// The menu's first row, Subtitles, is the on/off control: a switch as the Shadow and Box rows have,
// pressed from anywhere on the row; in the sheet it is a row under the sheet's title, not a second title.
test("the Subtitles row shows on and off as a switch, and a press on its word or its switch turns it", async () => {
  // The change is saved for a signed-in person after a pause: here nobody is.
  (globalThis as unknown as { fetch: unknown }).fetch = async () => new Response("{}", { status: 401 });
  // A setting's change is announced on the page's window, with the page's own events.
  Object.assign(globalThis, { CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });
  dom.window.localStorage.clear();
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(CaptionsBarControl, { past: ["en"] })); });
    await press(host.querySelector('button[aria-label="Subtitles"]')!);
    const sw = () => sheet()!.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Subtitles"]');
    assert.ok(sw(), "the row holds a switch");
    assert.equal(sw()!.closest("label")!.textContent, "Subtitles", "the row reads Subtitles and nothing else");
    assert.equal(sheet()!.querySelectorAll('[role="switch"]').length, 3, "Subtitles, Shadow and Box");
    const first = sw()!.getAttribute("aria-checked");
    await act(async () => { sw()!.closest("label")!.querySelector("span")!.click(); });
    assert.notEqual(sw()!.getAttribute("aria-checked"), first, "a press on the word turns it");
    await act(async () => { sw()!.click(); });
    assert.equal(sw()!.getAttribute("aria-checked"), first, "a press on the switch turns it back, once");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
