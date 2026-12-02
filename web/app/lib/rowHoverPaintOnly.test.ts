// Hovering a Community row must never change a row's box or the list's scroll position (k, 2026-11-11:
// "hovering over a message while locked at the bottom … elements jitter"). Measured on the throwaway pair
// (task 70 round 5, Chromium and Firefox, 1440 and 390, pinned to the bottom): no row's box, no scroll
// position and no pixel outside the hovered row and its bar changed. This holds the cause class shut:
// every hover rule that reaches a row — the stylesheet's and the row component's own utilities — may
// only paint (background, colour, opacity, visibility, an underline), and the one hover that shows
// something new, the action bar, is absolutely placed (out of the flow) — so a hover can never reflow
// the list. Run: node --test app/lib/rowHoverPaintOnly.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments, stripCssComments } from "./testSource.ts";

const css = stripCssComments(readFileSync(join(import.meta.dirname, "..", "globals.css"), "utf8"));
// The row and its shared parts (messageRowParts.tsx: the toolbar, the pills, the menus) are one row.
const rowOnly = stripComments(readFileSync(join(import.meta.dirname, "..", "components", "MatrixMessageRow.tsx"), "utf8"));
const parts = stripComments(readFileSync(join(import.meta.dirname, "..", "components", "messageRowParts.tsx"), "utf8"));
const row = `${rowOnly}\n${parts}`;
const PAINT = new Set(["background", "background-color", "color", "opacity", "visibility", "text-decoration", "text-decoration-line"]);

test("row_hover_is_paint_only: every stylesheet hover rule reaching a Community row only paints (the bar may appear, out of the flow)", () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, sel, body]) => ({ sel: sel!.trim().replace(/\s+/g, " "), props: [...body!.matchAll(/([a-z-]+)\s*:/g)].map((p) => p[1]!) }))
    .filter((r) => /:hover/.test(r.sel) && /\.mx-row|\.group:hover|\.mx-head|\.mx-scroll/.test(r.sel));
  assert.ok(rules.length >= 4, `vacuity: only ${rules.length} row hover rules found`);
  for (const r of rules) {
    for (const p of r.props) {
      const ok = PAINT.has(p) || (p === "display" && /> \.row-actions$/.test(r.sel));
      assert.ok(ok, `${r.sel} sets ${p} on hover — a hover may only paint`);
    }
  }
  // The bar that appears is out of the flow: absolutely placed in the row.
  assert.match(row, /className="row-actions absolute /);
  // End anchor: the stylesheet was read whole.
  assert.ok(css.length > 20_000, "vacuity: globals.css read short");
});

test("row_hover_utilities_are_paint_only: the row component's own hover: utilities only paint", () => {
  const used = [...row.matchAll(/(?<![\w-])hover:([a-z][\w/\[\].-]*)/g)].map((m) => m[1]!);
  assert.ok(used.length >= 8, `vacuity: only ${used.length} hover utilities found`);
  for (const u of used) assert.match(u, /^(bg-|text-(?!xs|sm|base|lg|xl|\d)|underline$|opacity-)/, `hover:${u} — a hover may only paint`);
  // End anchor: the component was read to its export.
  assert.match(rowOnly, /export const MatrixMessageRow = memo\(/);
  assert.match(parts, /toggleReaction,\n {2}\};\n\}\s*$/, "the parts read to their end");
});
