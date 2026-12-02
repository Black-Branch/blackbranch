// Arranging tabs (Sections `arrange`, task 58): a tab's menu opens from the
// keyboard (Shift+F10, the Menu key — WAI-ARIA APG Tabs), a right-click and a
// touch hold; a mouse drag and a hold-then-drag move a tab to a gap in any
// arranged row, the other row included; a press that became a drag or a menu
// never also selects the tab; an OS-claimed touch (touchcancel) leaves
// nothing armed.
//
// jsdom has no layout, so each tab's box is stubbed and `elementFromPoint` is
// answered from those boxes. The pixel proof is the real-browser look
// (task-58-shots/).
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/chrome/sectionsArrange.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";

installResizeObserverStub();
// ContextMenu narrows the opener with `instanceof HTMLElement` (a browser global jsdom does not install).
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
const { Sections } = await import("./Sections.tsx");
const { LONG_PRESS_MS } = await import("../../lib/chrome/useTabArrange.ts");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;

type K = "a1" | "a2" | "b1" | "b2";
const TAB_W = 60;
const ROW_Y = { a: 0, b: 100 }; // row a at y 0–36, row b at y 100–136

type Log = { changed: K[]; dropped: [string, string, K | null][]; ran: string[] };

function rect(x: number, y: number, w: number, h: number) {
  return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON() {} };
}

async function mount(log: Log) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const row = (zone: "a" | "b", keys: K[]) => React.createElement("div", { "data-row": zone },
    React.createElement(Sections<K>, {
      items: keys.map((k) => ({ key: k, label: k.toUpperCase() })),
      value: keys[0]!,
      onChange: (k: K) => { log.changed.push(k); },
      label: `Row ${zone}`,
      arrange: {
        zone,
        accepts: (k: string) => k !== "b2" || zone === "b",
        onDrop: (k: string, from: string, before: K | null) => { log.dropped.push([k, from, before]); },
        menu: (k: K) => [
          { label: "Move right", run: () => { log.ran.push(`right:${k}`); } },
          { label: "Move to the other row", run: () => { log.ran.push(`other:${k}`); } },
        ],
      },
    }));
  await act(async () => { root.render(React.createElement(React.Fragment, null, row("a", ["a1", "a2"]), row("b", ["b1", "b2"]))); });
  // Layout stubs: each row's wrap and list span x 0–400; its tabs sit side by side from x 0.
  for (const zone of ["a", "b"] as const) {
    const r = host.querySelector(`[data-row="${zone}"]`)!;
    const y = ROW_Y[zone];
    for (const el of [r.querySelector(".chrome-sections-wrap"), r.querySelector(".chrome-sections")]) {
      Object.defineProperty(el, "getBoundingClientRect", { value: () => rect(0, y, 400, 36), configurable: true });
    }
    r.querySelectorAll('[role="tab"]').forEach((t, i) => {
      Object.defineProperty(t, "getBoundingClientRect", { value: () => rect(i * TAB_W, y, TAB_W, 36), configurable: true });
    });
  }
  // elementFromPoint from the stubbed boxes: the tab under the point, else its row's wrap.
  Object.defineProperty(doc, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      for (const t of Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]'))) {
        const r = t.getBoundingClientRect();
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return t;
      }
      const zone = y >= ROW_Y.b && y < ROW_Y.b + 36 ? "b" : y >= 0 && y < 36 ? "a" : null;
      return zone ? host.querySelector(`[data-row="${zone}"] .chrome-sections-wrap`) : doc.body;
    },
  });
  const tab = (k: K) => Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent?.includes(k.toUpperCase()))!;
  const menu = () => doc.querySelector('[role="menu"]');
  // A release swallows the next mousedown/click for 400 ms (useTabArrange); a real browser hands it the
  // release's own click at once, jsdom does not — so let the window lapse before the next test.
  const unmount = async () => { await act(async () => root.unmount()); host.remove(); doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove()); await new Promise((r) => setTimeout(r, 450)); };
  return { host, tab, menu, unmount };
}

const pointer = (type: string, x: number, y: number, pointerType = "mouse", target?: EventTarget) => act(async () => {
  const ev = new dom.window.PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, pointerType, button: 0, bubbles: true, cancelable: true });
  (target ?? dom.window).dispatchEvent(ev);
});
const click = (el: HTMLElement) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const fresh = (): Log => ({ changed: [], dropped: [], ran: [] });

test("keyboard: Shift+F10 on a focused tab opens its menu; a row runs its move", async () => {
  const log = fresh();
  const m = await mount(log);
  assert.equal(m.tab("a1").getAttribute("aria-haspopup"), "menu");
  await act(async () => { m.tab("a1").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })); });
  const items = Array.from(m.menu()?.querySelectorAll('[role="menuitem"]') ?? []).map((b) => b.textContent);
  assert.deepEqual(items, ["Move right", "Move to the other row"]);
  await click(m.menu()!.querySelector<HTMLElement>('[role="menuitem"]')!);
  assert.deepEqual(log.ran, ["right:a1"]);
  assert.equal(m.menu(), null, "the menu closes after a move");
  await m.unmount();
});

test("the Menu key and a right-click open the same menu", async () => {
  const log = fresh();
  const m = await mount(log);
  await act(async () => { m.tab("b1").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true })); });
  assert.ok(m.menu(), "Menu key");
  await act(async () => { doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await act(async () => { m.tab("a2").dispatchEvent(new dom.window.MouseEvent("contextmenu", { clientX: 70, clientY: 10, bubbles: true, cancelable: true })); });
  assert.ok(m.menu(), "right-click");
  await m.unmount();
});

test("original path: a mouse drag from one row drops into the gap of the other, and the release does not select", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "mouse", m.tab("a1"));
  await pointer("pointermove", 40, 10);
  assert.ok(doc.querySelector(".chrome-tab-ghost"), "a label follows the pointer");
  assert.ok(m.tab("a1").hasAttribute("data-lifted"), "the dragged tab dims");
  await pointer("pointermove", 70, 110); // over b2's left half: the gap before b2
  const rowB = m.host.querySelector('[data-row="b"] .chrome-sections-wrap') as HTMLElement;
  assert.ok(rowB.hasAttribute("data-drop"), "the target row shows its drop marker");
  assert.match((rowB.querySelector(".chrome-drop-marker") as HTMLElement).style.transform, /translateX\(60px\)/);
  await pointer("pointerup", 70, 110);
  await click(m.tab("a1"));
  assert.deepEqual(log.dropped, [["a1", "a", "b2"]]);
  assert.deepEqual(log.changed, [], "the drag's own click was swallowed");
  assert.equal(doc.querySelector(".chrome-tab-ghost"), null, "the label is gone");
  assert.ok(!m.tab("a1").hasAttribute("data-lifted"));
  await m.unmount();
});

test("a drop past the last tab lands at the end; a refusing row takes nothing", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 90, 10, "mouse", m.tab("a2"));
  await pointer("pointermove", 300, 110);
  await pointer("pointerup", 300, 110);
  assert.deepEqual(log.dropped, [["a2", "a", null]]);
  // b2 may not go to row a (accepts says no): the drop is refused.
  await pointer("pointerdown", 90, 110, "mouse", m.tab("b2"));
  await pointer("pointermove", 10, 10);
  assert.ok(!m.host.querySelector('[data-row="a"] .chrome-sections-wrap')!.hasAttribute("data-drop"));
  await pointer("pointerup", 10, 10);
  assert.equal(log.dropped.length, 1);
  await m.unmount();
});

test("a plain click still selects (a small wobble is not a drag)", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 90, 10, "mouse", m.tab("a2"));
  await pointer("pointermove", 92, 11);
  await pointer("pointerup", 92, 11);
  await click(m.tab("a2"));
  assert.deepEqual(log.changed, ["a2"]);
  assert.deepEqual(log.dropped, []);
  await m.unmount();
});

test("touch: a hold then release opens the menu and swallows the tap; a hold then move drags", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "touch", m.tab("a1"));
  await wait(LONG_PRESS_MS + 50);
  assert.ok(m.tab("a1").hasAttribute("data-lifted"), "the held tab lifts");
  await pointer("pointerup", 30, 10, "touch");
  // The browser may still turn the release into a tap: a compatibility mousedown, then a click.
  await act(async () => { m.tab("a1").dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
  await click(m.tab("a1"));
  assert.ok(m.menu(), "release without moving: the menu, and the release's own mousedown did not close it as an outside tap");
  assert.deepEqual(log.changed, []);
  await act(async () => { doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

  await pointer("pointerdown", 30, 10, "touch", m.tab("a1"));
  await wait(LONG_PRESS_MS + 50);
  await pointer("pointermove", 90, 10, "touch");
  await pointer("pointermove", 100, 10, "touch"); // over a2's right half: the gap after a2 (the end)
  await pointer("pointerup", 100, 10, "touch");
  assert.deepEqual(log.dropped, [["a1", "a", null]]);
  await m.unmount();
});

test("touch: moving before the hold is a scroll — nothing lifts, nothing opens", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "touch", m.tab("a1"));
  await pointer("pointermove", 60, 10, "touch");
  await wait(LONG_PRESS_MS + 50);
  assert.ok(!m.tab("a1").hasAttribute("data-lifted"));
  await pointer("pointerup", 60, 10, "touch");
  assert.equal(m.menu(), null);
  await m.unmount();
});

test("retry after an OS-claimed gesture: touchcancel mid-hold disarms the timer, and the next tap selects normally", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "touch", m.tab("a1"));
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event("touchcancel")); });
  await wait(LONG_PRESS_MS + 50);
  assert.ok(!m.tab("a1").hasAttribute("data-lifted"), "the stolen gesture armed nothing");
  assert.equal(m.menu(), null);
  await click(m.tab("a2"));
  assert.deepEqual(log.changed, ["a2"], "the next tap was not swallowed");
  await m.unmount();
});

test("restart: a row mounted again is a drop zone again (registration follows the mount)", async () => {
  const log = fresh();
  const first = await mount(log);
  await first.unmount();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "mouse", m.tab("a1"));
  await pointer("pointermove", 10, 110);
  await pointer("pointerup", 10, 110);
  assert.deepEqual(log.dropped, [["a1", "a", "b1"]]);
  await m.unmount();
});

test("Escape during a drag cancels it: no drop, no selection", async () => {
  const log = fresh();
  const m = await mount(log);
  await pointer("pointerdown", 30, 10, "mouse", m.tab("a1"));
  await pointer("pointermove", 10, 110);
  await act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await pointer("pointerup", 10, 110);
  assert.deepEqual(log.dropped, []);
  assert.equal(doc.querySelector(".chrome-tab-ghost"), null);
  await m.unmount();
});

test("wiring: a drag writes transforms only (no layout per move), and the touch path handles all four events", () => {
  const drag = stripComments(readFileSync(new URL("../../lib/chrome/tabDrag.ts", import.meta.url), "utf8"));
  const press = stripComments(readFileSync(new URL("../../lib/chrome/useTabArrange.ts", import.meta.url), "utf8"));
  assert.doesNotMatch(drag, /style\.(left|top|width|height|margin)/, "a per-move layout write");
  for (const ev of ["pointermove", "pointerup", "pointercancel", "touchmove", "touchcancel"]) {
    assert.ok(press.includes(`"${ev}"`), `the press does not handle ${ev}`);
  }
  assert.match(press, /addEventListener\("touchmove", onTouchMove, \{ passive: false \}\)/);
  assert.match(drag, /export function startTabDrag[\s\S]*\}\s*$/, "vacuity anchor: tabDrag.ts read to its end");
});
