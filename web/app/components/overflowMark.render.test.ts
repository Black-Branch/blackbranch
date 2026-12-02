// The fade on Home's own card (task 102, the fourth review 5c): `data-over` — and with it the mask —
// is set ONLY while the content is wider than its box. A name that fits has no fade.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

const fire: (() => void)[] = [];
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { constructor(cb: () => void) { fire.push(cb); } observe() {} disconnect() {} };
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = class { constructor(cb: () => void) { fire.push(cb); } observe() {} disconnect() {} };
const { useOverflowMark } = await import("./overflowMark.ts");
const { createRoot } = await import("react-dom/client");

test("a name that fits has no fade; one that does not fit has it; room again, the fade goes", async () => {
  const doc = dom.window.document;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  let content = 120;
  const proto = dom.window.HTMLElement.prototype;
  const sw = Object.getOwnPropertyDescriptor(proto, "scrollWidth"), cw = Object.getOwnPropertyDescriptor(proto, "clientWidth");
  Object.defineProperty(proto, "scrollWidth", { configurable: true, get() { return (this as HTMLElement).dataset.box ? content : 0; } });
  Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return (this as HTMLElement).dataset.box ? 200 : 0; } });
  function Name() {
    const ref = useOverflowMark();
    return React.createElement("div", { ref, "data-box": "1", className: "data-over:[mask-image:x]" }, React.createElement("span", null, "teststreamer"));
  }
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(Name)); });
    const box = host.querySelector<HTMLElement>("[data-box]")!;
    assert.equal(box.hasAttribute("data-over"), false, "fits: no fade");
    content = 260;
    await act(async () => { fire.forEach((f) => f()); });
    assert.equal(box.hasAttribute("data-over"), true, "wider than its box: the fade");
    content = 150;
    await act(async () => { fire.forEach((f) => f()); });
    assert.equal(box.hasAttribute("data-over"), false, "fits again: no fade");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (sw) Object.defineProperty(proto, "scrollWidth", sw); else delete (proto as unknown as Record<string, unknown>).scrollWidth;
    if (cw) Object.defineProperty(proto, "clientWidth", cw); else delete (proto as unknown as Record<string, unknown>).clientWidth;
  }
});
