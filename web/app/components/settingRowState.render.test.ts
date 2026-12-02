// A line row's state (task 103 fix 1, k: "improperly spaced"): a state label beside a switch made the
// row wrap at 390 and the switch land on the LEFT under the name, while the next row's switch sat on
// the right. The row now carries the state in its own slot after the control: the control (the switch)
// stays where every line row puts it, and only the state wraps. A row without a state is unchanged.
// The measured proof (both switches' right edges equal at 390) is the look script
// look/103-fix1.mjs; this pins the structure that makes it so.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/settingRowState.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import "../lib/testTsx.ts";
const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SettingRow, StateLabel } = await import("./SettingRows.tsx");

const el = React.createElement;
const html = (props: Record<string, unknown>) => renderToStaticMarkup(el(SettingRow as never, props as never));

test("a line row's state sits in its own slot after the control, never inside it", () => {
  const out = html({ layout: "line", name: "Check chat messages", control: el("button", { role: "switch" }, "s"), state: el(StateLabel as never, { tone: "warn" } as never, "Check task off") });
  const control = out.indexOf("data-row-control");
  const state = out.indexOf("data-row-state");
  assert.ok(control > 0 && state > control, `the state slot comes after the control: ${out}`);
  const controlSpan = out.slice(control, state);
  assert.ok(!controlSpan.includes("Check task off"), "the label is not part of the control");
  assert.match(out.slice(state), /Check task off/);
  // On a phone the slot takes its own line (the switch keeps its place); on a wider row it follows the control.
  assert.match(out, /class="[^"]*\bbasis-full\b[^"]*\bsm:basis-auto\b[^"]*" data-row-state=""/);
});

test("the switch's place does not depend on a state: the control span is the same with and without one", () => {
  const control = el("button", { role: "switch" }, "s");
  const bare = html({ layout: "line", name: "Skip paying supporters", control });
  const withState = html({ layout: "line", name: "Skip paying supporters", control, state: el(StateLabel as never, {} as never, "Off") });
  const span = (s: string) => s.slice(s.indexOf("<span", s.indexOf("data-row-name") + 1), s.indexOf("</button>") + 9);
  assert.equal(span(bare), span(withState));
  assert.ok(!bare.includes("data-row-state"), "no empty slot on a row without a state");
});

test("the panels pass a state label through the slot, not inside the control (Automod, the Chat bot, a task row)", () => {
  const src = readFileSync(join(import.meta.dirname, "../features/instance/AiPanel.tsx"), "utf8");
  for (const words of ["Check task off", "Replies task off", "Not running", "Follows Memory"]) {
    const at = src.indexOf(`>${words}</StateLabel>`);
    assert.ok(at > 0, `vacuity: ${words} is in the panel`);
    const before = src.slice(0, at);
    assert.ok(before.lastIndexOf("state={") > before.lastIndexOf("control={"), `${words} is passed as the row's state`);
  }
  assert.match(src.trimEnd(), /\n\}$/, "vacuity: the panel was read to its end");
});
