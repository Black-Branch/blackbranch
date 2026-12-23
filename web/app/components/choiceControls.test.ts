// The tip form on a light surface (owner-approved look, 2026-12-12): an unpicked amount chip is a
// tint of the surface's ink with ink-coloured text, a field is the surface's own fill inside its
// outline, and on a dark surface both keep today's fixed fills (the raised chip, the canvas field).
// The chips and fields are mounted for real; the stylesheet half reads globals.css because what it
// pins is a style rule no renderer here can see (jsdom resolves neither var() fallbacks nor
// color-mix(), and the cascade layer is what lets the picked chip's utilities win). The contrast
// half runs textInk.ts inkProps on the two approved looks.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/choiceControls.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act, serveJson } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import { stripCssComments } from "../lib/testSource.ts";
import { inkProps, INK_DESIGN, INK_SCOPES, type InkInput } from "../lib/textInk.ts";
import { PAGE_DEFAULTS } from "../lib/panelColours.ts";

serveJson({});
const { ChoiceChip } = await import("./PayControls.tsx");
const { TipForm } = await import("../features/support/TipForm.tsx");
const { createRoot } = await import("react-dom/client");
type ChipProps = Parameters<typeof ChoiceChip>[0];

function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(el));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

test("an unpicked chip is a .choice-chip with no fixed fill of its own; the picked one keeps the strong fill", () => {
  const m = mount(React.createElement("div", null,
    React.createElement(ChoiceChip, { selected: false, onClick: () => {} } as ChipProps, "$3"),
    React.createElement(ChoiceChip, { selected: true, onClick: () => {} } as ChipProps, "$5")));
  try {
    const [off, on] = Array.from(m.host.querySelectorAll("button"));
    assert.ok(off && on, "two chips");
    assert.equal(off.getAttribute("aria-pressed"), "false");
    assert.ok(off.classList.contains("choice-chip"));
    for (const c of ["bg-raised", "text-body", "hover:bg-control", "bg-strong"]) assert.ok(!off.classList.contains(c), c);
    assert.ok(on.classList.contains("bg-strong") && on.classList.contains("text-on-accent"));
    assert.ok(!on.classList.contains("choice-chip"));
    for (const b of [off, on]) assert.ok(b.classList.contains("focus-visible:ring-edge-bright") && b.classList.contains("disabled:opacity-50"), "focus ring and disabled as before");
  } finally { m.unmount(); }
});

test("the tip form's fields (Other amount, name, message) are .form-field, never the fixed canvas", () => {
  const m = mount(React.createElement(TipForm, { busy: false, signedIn: false, initialName: "", onSubmit: () => {} }));
  try {
    const other = m.host.querySelector('input[aria-label="Other amount"]')!.closest("label")!;
    const name = m.host.querySelector('input[aria-label="Your name"]')!;
    const message = m.host.querySelector("textarea")!;
    for (const [n, el] of [["other", other], ["name", name], ["message", message]] as const) {
      assert.ok(el, n);
      assert.ok(el.classList.contains("form-field"), n);
      assert.ok(!el.classList.contains("bg-canvas"), n);
      assert.ok(el.classList.contains("border-edge-strong"), `${n}: its outline`);
    }
    assert.ok(m.host.querySelectorAll(".bg-canvas, .bg-raised").length === 0, "no fixed fill left in the form");
  } finally { m.unmount(); }
});

// ── the stylesheet ────────────────────────────────────────────────────────────
const css = stripCssComments(readFileSync(join(process.cwd(), "app/globals.css"), "utf8"));
const comp = (() => {
  const at = css.indexOf(".choice-chip {");
  assert.ok(at > 0, ".choice-chip rule");
  const open = css.lastIndexOf("@layer components {", at);
  assert.ok(open > 0 && css.slice(open, at).split("}").length < 2, "the chip rule sits in the components layer");
  return css.slice(open, css.indexOf("\n}\n", at));
})();

test("light values come only from --light-ink; every dark fallback is today's fill", () => {
  assert.match(comp, /\.choice-chip \{\s*--chip-fill: color-mix\(in srgb, var\(--light-ink\) 9%, transparent\);\s*background-color: var\(--chip-fill, var\(--color-raised\)\);\s*color: var\(--color-body\);/);
  assert.match(comp, /@media \(hover: hover\) \{\s*\.choice-chip:hover \{\s*--chip-fill: color-mix\(in srgb, var\(--light-ink\) 15%, transparent\);\s*background-color: var\(--chip-fill, var\(--color-control\)\);/);
  assert.match(comp, /--field-fill: color-mix\(in srgb, var\(--light-ink\) 0%, transparent\);/);
  assert.match(comp, /background-color: var\(--field-fill, var\(--color-canvas\)\);/);
  assert.match(comp, /html\.ink-on \.form-field \{ --field-dark-muted: var\(--ink-fixed-muted\); \}/, "the sign keeps the canvas's muted on a dark surface");
  assert.match(comp, /html\.ink-on\.card-custom \.bb-card \.form-field \{ --field-dark-muted: var\(--ink-card-muted\); \}/, "…and the card's inside a picked card colour");
  assert.match(comp, /\.form-field > \* \{ --color-muted: var\(--field-muted\); \}/);
  assert.match(comp, /color: var\(--field-light-muted, color-mix\(in oklab, currentcolor 50%, transparent\)\);/, "placeholder: muted on light, Tailwind's own on dark");
  // Light values never come from anything but the gate.
  for (const m of comp.matchAll(/color-mix\(in srgb, var\(--([a-z-]+)\)/g)) assert.equal(m[1], "light-ink");
});

test("every ink scope carries the gate from its own property; no scope (and no chip or field rule) re-points the control pair", () => {
  for (const scope of INK_SCOPES) assert.ok(css.includes(`--light-ink: var(--ink-${scope}-light);`), scope);
  for (const block of [...css.matchAll(/html\.ink-on[^{]*\{([^}]*)\}/g)].map((b) => b[1]!).concat(comp)) {
    assert.doesNotMatch(block, /--color-control(-strong)?\s*:/);
  }
  assert.ok(css.trim().endsWith("}"), "globals.css read to its end");
});

// ── the ink: where it is light, and what reads on it ─────────────────────────
type C = number[];
const rgb = (h: string): C => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: C) => {
  const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: C, b: C) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top: C, a: number, bot: C): C => top.map((v, i) => v * a + bot[i]! * (1 - a));
const BASE: InkInput = { bgStart: PAGE_DEFAULTS.bgStart, bgEnd: PAGE_DEFAULTS.bgEnd, panelTint: PAGE_DEFAULTS.panelTint, barAlpha: 1, bodyAlpha: 1, glassColor: "#0c101c", glassAlpha: 0.82, cardColor: "" };

test("--ink-<scope>-light is written exactly where the ink is black, never on the fixed or raised fills", () => {
  for (const input of [BASE, { ...BASE, bgStart: "#ece8df", bgEnd: "#d9d3c6" }, { ...BASE, cardColor: "#ece4cf" }, { ...BASE, glassColor: "#f5efe0", glassAlpha: 0.9 }, { ...BASE, cardColor: "#202833" }]) {
    const p = inkProps(input, INK_DESIGN);
    for (const scope of INK_SCOPES) {
      if (p[`--ink-${scope}`] === undefined) continue;
      assert.equal(p[`--ink-${scope}-light`], p[`--ink-${scope}`] === "#000000" ? "#000000" : undefined, `${JSON.stringify(input)} ${scope}`);
    }
    assert.equal(p["--ink-fixed-light"], undefined);
    assert.equal(p["--ink-raised-light"], undefined);
  }
  const d = inkProps(BASE, INK_DESIGN);
  assert.equal(Object.keys(d).filter((k) => k.endsWith("-light")).length, 0, "the default look: no surface is light, every fallback holds");
});

test("4.5:1 on the approved looks: unpicked chip text on its tint, the placeholder and the sign, the picked chip", () => {
  // The shares the stylesheet paints: rest first, hover second.
  const [tint, hover]: number[] = [...comp.matchAll(/--chip-fill: color-mix\(in srgb, var\(--light-ink\) (\d+)%/g)].map((m) => Number(m[1]) / 100);
  assert.ok(tint && hover && hover > tint, "rest and a stronger hover");
  const looks = [
    { name: "light page", input: { ...BASE, bgStart: "#ece8df", bgEnd: "#d9d3c6" }, scope: "page", under: ["#ece8df", "#d9d3c6"], cardFill: 0.04 },
    { name: "cream card", input: { ...BASE, cardColor: "#ece4cf" }, scope: "card", under: ["#ece4cf"], cardFill: 0 },
  ];
  for (const l of looks) {
    const p = inkProps(l.input, INK_DESIGN);
    const ink = rgb(p[`--ink-${l.scope}`]!);
    assert.deepEqual(ink, [0, 0, 0], `${l.name}: a light surface`);
    for (const u of l.under) {
      const surface = over(ink, l.cardFill, rgb(u)); // the uncoloured card's 4 % fill of the ink, or the card colour itself
      for (const share of [tint, hover] as number[]) {
        const a: number = share;
        const c = contrast(rgb(p[`--ink-${l.scope}-body`]!), over(ink, a, surface));
        assert.ok(c >= 4.5, `${l.name} ${u}: chip text on ${a * 100}% reads ${c.toFixed(2)}:1`);
      }
      const m = contrast(rgb(p[`--ink-${l.scope}-muted`]!), surface);
      assert.ok(m >= 4.5, `${l.name} ${u}: placeholder and sign read ${m.toFixed(2)}:1`);
    }
    const picked = contrast(rgb(p[`--ink-${l.scope}-on-accent`]!), rgb(p[`--ink-${l.scope}-strong`]!));
    assert.ok(picked >= 4.5, `${l.name}: picked chip reads ${picked.toFixed(2)}:1`);
  }
});
