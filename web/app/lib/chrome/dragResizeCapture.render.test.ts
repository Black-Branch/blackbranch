// A floating window's move and corner drags (useDragResize) end on a lost pointer capture, as the
// pane dividers do (useDivider): before, only pointerup and pointercancel ended them, so a capture
// taken away mid-drag (the browser, a system gesture) left the window following a pointer with no
// button held. And a setPointerCapture that throws starts no drag.
// Real hook, mounted; real pointer events dispatched on the handles.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=3G node --test app/lib/chrome/dragResizeCapture.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../testDom.ts";
import "../testTsx.ts";

Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
Object.defineProperty(dom.window, "innerHeight", { value: 900, configurable: true });
// A throwing setPointerCapture escapes React's handler on the old code; keep it from ending the file.
dom.window.addEventListener("error", (e) => e.preventDefault());

const { createRoot } = await import("react-dom/client");
const { useDragResize } = await import("./useDragResize.ts");
type Box = import("./useDragResize.ts").Box;

const e = React.createElement;
const seen: { box: Box | null } = { box: null };
function Win() {
  const d = useDragResize({ x: 100, y: 100, w: 400, h: 300 });
  React.useEffect(() => { seen.box = d.box; });
  return e("div", null,
    e("div", { "data-bar": "", ...d.dragHandleProps }),
    e("div", { "data-corner": "", ...d.resizeHandleProps("se") }));
}

async function mount(capture: () => void = () => {}) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(e(Win)); });
  for (const el of host.querySelectorAll<HTMLElement>("[data-bar], [data-corner]")) {
    el.setPointerCapture = capture;
    el.hasPointerCapture = () => false;
    el.releasePointerCapture = () => {};
  }
  return {
    bar: host.querySelector<HTMLElement>("[data-bar]")!,
    corner: host.querySelector<HTMLElement>("[data-corner]")!,
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
const pointer = (el: HTMLElement, type: string, x: number, y: number, buttons = 1) => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent(type, { pointerId: 1, button: 0, buttons, clientX: x, clientY: y, pointerType: "mouse", bubbles: true }));
});

for (const handle of ["bar", "corner"] as const) {
  test(`${handle}: a lost capture mid-drag ends it once, keeps the box reached, and a later move with no button moves nothing`, async () => {
    const m = await mount();
    const el = m[handle];
    await pointer(el, "pointerdown", 200, 200);
    await pointer(el, "pointermove", 260, 230);
    const reached = handle === "bar" ? { x: 160, y: 130, w: 400, h: 300 } : { x: 100, y: 100, w: 460, h: 330 };
    assert.deepEqual(seen.box, reached, "vacuity: the window follows the pointer");
    await pointer(el, "lostpointercapture", 260, 230, 0);
    assert.deepEqual(seen.box, reached, "the box reached is kept");
    await pointer(el, "pointermove", 400, 400, 0);
    assert.deepEqual(seen.box, reached, "a hover after the end moves nothing");
    await pointer(el, "lostpointercapture", 400, 400, 0);
    await pointer(el, "pointerup", 400, 400, 0);
    assert.deepEqual(seen.box, reached, "a second ending changes nothing");
    // The next press drags from the box reached.
    await pointer(el, "pointerdown", 400, 400);
    await pointer(el, "pointermove", 410, 400);
    assert.equal(handle === "bar" ? seen.box!.x : seen.box!.w, (handle === "bar" ? reached.x : reached.w) + 10, "a new drag starts where the last one ended");
    await pointer(el, "pointerup", 410, 400, 0);
    await m.unmount();
  });

  test(`${handle}: a setPointerCapture that throws starts no drag`, async () => {
    const m = await mount(() => { throw new dom.window.DOMException("no such pointer", "NotFoundError"); });
    const el = m[handle];
    await pointer(el, "pointerdown", 200, 200);
    await pointer(el, "pointermove", 300, 300, 0);
    assert.deepEqual(seen.box, { x: 100, y: 100, w: 400, h: 300 }, "the window did not move");
    await m.unmount();
  });
}
