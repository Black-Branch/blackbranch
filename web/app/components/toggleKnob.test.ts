// Task 89 item 5 (seen in round 6): on a light page an OFF switch's knob was dark on a dark track.
// Why: the OFF track is `bg-control`, the site's own fixed fill (never re-pointed by the readable-
// ink rule), while the knob was `bg-strong`, the PAGE's ink — black on a light page. The knob sits
// on the track, not on the page, so it takes the ink of the track: `on-control`, a fixed colour
// beside `control` in @theme that no ink scope re-points, holding 3:1 (WCAG non-text) on it.
// The ON state is unchanged: a `bg-strong` track and a `bg-on-accent` knob, both from the same
// ink scope, so they always read against each other.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/toggleKnob.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments, stripCssComments } from "../lib/testSource.ts";

const web = process.cwd();
const rawTsx = readFileSync(join(web, "app/components/SettingsControls.tsx"), "utf8");
const tsx = stripComments(rawTsx);
const css = stripCssComments(readFileSync(join(web, "app/globals.css"), "utf8"));

type C = number[];
const lum = (c: C) => {
  const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: C, b: C) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function oklchToRgb(L: number, Cc: number, H: number): C {
  const h = (H * Math.PI) / 180, A = Cc * Math.cos(h), B = Cc * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return lin.map((x) => { x = Math.max(0, Math.min(1, x)); return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)); });
}
/** A token's colour as @theme declares it (#rgb, #rrggbb or oklch). */
function themeColour(name: string): C {
  const m = new RegExp(`--color-${name}:\\s*([^;]+);`).exec(css);
  assert.ok(m, `--color-${name} is declared`);
  const v = m![1]!.trim();
  if (v.startsWith("#")) {
    const h = v.length === 4 ? "#" + v[1]!.repeat(2) + v[2]!.repeat(2) + v[3]!.repeat(2) : v;
    return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const o = /oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/.exec(v);
  assert.ok(o, `--color-${name} is a colour literal, not ${v}`);
  return oklchToRgb(Number(o![1]) / 100, Number(o![2]), Number(o![3]));
}

const toggle = (() => {
  const at = tsx.indexOf("export function Toggle(");
  assert.ok(at >= 0, "Toggle not found in SettingsControls.tsx");
  return tsx.slice(at, tsx.indexOf("\n}\n", at));
})();

test("the OFF knob takes the track's ink (on-control), never the page's (strong)", () => {
  assert.match(toggle, /\$\{on \? "translate-x-4 bg-on-accent" : "bg-on-control"\}/, "the knob's two states");
  assert.doesNotMatch(toggle, /: "bg-strong"\}/, "the OFF knob is the page ink again — dark on the dark track on a light page");
});

test("the tracks are unchanged: ON = bg-strong, OFF = the fixed bg-control", () => {
  assert.match(toggle, /\$\{on \? "bg-strong" : "bg-control"\}/);
});

test("on-control is a fixed colour: declared in @theme, re-pointed by no readable-ink scope", () => {
  themeColour("on-control");
  for (const block of css.matchAll(/html\.ink-on[^{]*\{([^}]*)\}/g)) {
    assert.doesNotMatch(block[1]!, /--color-on-control\s*:/, "an ink scope re-points on-control — it would follow the page again");
    assert.doesNotMatch(block[1]!, /--color-control\s*:/, "an ink scope re-points control — the knob's pair would come apart");
  }
});

test("the OFF knob holds 3:1 (WCAG non-text contrast) on its track", () => {
  const c = contrast(themeColour("on-control"), themeColour("control"));
  assert.ok(c >= 3, `on-control on control reads ${c.toFixed(2)}:1`);
});

test("SettingsControls.tsx is whole — vacuity anchor", () => {
  assert.ok(rawTsx.trimEnd().endsWith("}"), "SettingsControls.tsx truncated");
  assert.ok(toggle.length > 200, "the Toggle slice is too short to hold the assertions above");
});
