// The tip form's amount row keeps "$ Other" on the presets' line at 390 px (task 109: it wrapped
// alone onto its own line). jsdom has no layout, so the row's widths are checked as the classes that
// make them (the 390-px look is measured headless in the task-109 report):
//   at 390 px the form's row is 316 px wide. The four presets at px-3 are 43 + 43 + 50 + 52 = 188 px
//   with three 8-px gaps (212), the box's gap 8: 96 px are left. The box needs its px-3 (24), the
//   sign (~8), gap-1 (4) and "Other" (~38) = ~74 px, so it takes a 5.5rem (88-px) floor and grows
//   into the rest. At px-4 the presets took 244 px and left 64: the 112-px box (w-28) wrapped.
//   Where even 88 px is not left (a 320-px phone), the box wraps and fills its own line.
//
// Run: node --test app/features/support/tipFormAmountRow.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, serveJson } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

serveJson({});
const { TipForm } = await import("./TipForm.tsx");
const { createRoot } = await import("react-dom/client");

test("the amount row: presets narrow on a phone, and the Other box takes the rest of their line", () => {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(TipForm, { busy: false, signedIn: true, initialName: "", onSubmit: () => {} })));
  const box = host.querySelector('input[placeholder="Other"]')!.closest("label")!;
  const row = box.parentElement!;
  const presets = [...row.querySelectorAll(":scope > button")];
  assert.equal(presets.length, 4, "vacuity: the four presets rendered beside the box");
  for (const b of presets) {
    assert.match(b.className, /(^|\s)px-3(\s|$)/, "a preset is px-3 on a phone");
    assert.match(b.className, /(^|\s)sm:px-4(\s|$)/, "and px-4 from sm up");
  }
  assert.match(box.className, /(^|\s)flex-1(\s|$)/, "the box grows into what the presets leave");
  assert.match(box.className, /(^|\s)min-w-\[5\.5rem\](\s|$)/, "with a floor that fits the sign and Other");
  assert.doesNotMatch(box.className, /(^|\s)w-28(\s|$)/, "the fixed 112-px width that wrapped alone is gone");
  act(() => root.unmount());
  host.remove();
});
