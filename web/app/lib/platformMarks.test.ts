// The platform marks fit their box (task 70 round 5: the Discord mark ran to x 25.9 in a 24-wide
// viewBox, so its right side was cut off). Every path's points — each segment's end and, for cubic curves,
// their true extremes (where the curve turns) — must lie inside 0..24, read by a
// small parser of the path data with every relative command made absolute. Arcs are checked by their
// end points and their radius around them. Run: node --test app/lib/platformMarks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dirname, "..", "components", "PlatformIcon.tsx"), "utf8");
const PATHS: Record<string, string> = {};
for (const m of src.matchAll(/\n {2}([a-z]+):\n?\s*"([^"]+)",/g)) PATHS[m[1]!] = m[2]!;

/** A cubic Bézier's end and its true extremes (where its derivative is zero) — the curve's own bounds,
 *  not its control points' (which may lie outside while the curve does not). */
function cubicExtrema(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number]): [number, number][] {
  const at = (t: number, i: 0 | 1) => (1 - t) ** 3 * p0[i] + 3 * (1 - t) ** 2 * t * p1[i] + 3 * (1 - t) * t ** 2 * p2[i] + t ** 3 * p3[i];
  const ts: number[] = [1];
  for (const i of [0, 1] as const) {
    const a = -p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i], b = 2 * (p0[i] - 2 * p1[i] + p2[i]), c = p1[i] - p0[i];
    if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) ts.push(-c / b); continue; }
    const disc = b * b - 4 * a * c;
    if (disc >= 0) ts.push((-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a));
  }
  return ts.filter((t) => t > 0 && t <= 1).map((t) => [at(t, 0), at(t, 1)]);
}

/** Every point a path's commands name, in absolute coordinates (arcs: end point ± radius). */
function points(d: string): [number, number][] {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+)(?:e-?\d+)?/g) ?? [];
  const out: [number, number][] = [];
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cmd = "";
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i]!)) cmd = tokens[i++]!;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const pt = (px: number, py: number): [number, number] => (rel ? [x + px, y + py] : [px, py]);
    if (C === "Z") { x = sx; y = sy; continue; }
    if (C === "M" || C === "L" || C === "T") { const p = pt(num(), num()); out.push(p); [x, y] = p; if (C === "M") { [sx, sy] = p; cmd = rel ? "l" : "L"; } continue; }
    if (C === "H") { const v = num(); x = rel ? x + v : v; out.push([x, y]); continue; }
    if (C === "V") { const v = num(); y = rel ? y + v : v; out.push([x, y]); continue; }
    if (C === "C") { const a = pt(num(), num()), b = pt(num(), num()), e = pt(num(), num()); out.push(...cubicExtrema([x, y], a, b, e)); [x, y] = e; continue; }
    if (C === "S" || C === "Q") { const a = pt(num(), num()), e = pt(num(), num()); out.push(a, e); [x, y] = e; continue; }
    if (C === "A") {
      const rx = num(), ry = num(); num(); num(); num();
      const e = pt(num(), num());
      // A large arc may bulge past both ends by up to its radius; small arcs (the rounded corners) are
      // bounded by their ends ± radius as well.
      const r = Math.min(Math.max(rx, ry), Math.hypot(e[0] - x, e[1] - y) / 2);
      out.push(e, [Math.min(x, e[0]) - 0, Math.min(y, e[1]) - 0]);
      if (r < 1) out.push([e[0] - r, e[1] - r], [e[0] + r, e[1] + r]);
      [x, y] = e;
      continue;
    }
    throw new Error(`unknown path command ${cmd}`);
  }
  return out;
}

test("platform_marks_fit_their_box: every mark's points lie inside the 0 0 24 24 viewBox", () => {
  for (const k of ["twitch", "youtube", "kick", "discord"]) assert.ok(PATHS[k], `vacuity: no path for ${k}`);
  for (const [k, d] of Object.entries(PATHS)) {
    const pts = points(d);
    assert.ok(pts.length > 3, `vacuity: ${k} parsed to ${pts.length} points`);
    const bad = pts.filter(([px, py]) => px < -0.01 || py < -0.01 || px > 24.01 || py > 24.01);
    assert.deepEqual(bad.slice(0, 3), [], `${k}: a point outside the viewBox — the mark is cut off`);
  }
});

test("the old Discord path is what this would have caught (break-verify of the parser)", () => {
  const old = "M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.3.5a15 15 0 0 1 4.3 2.1 14 14 0 0 0-12.8 0A15 15 0 0 1 11 3.5L10.6 3a19.8 19.8 0 0 0-4.9 1.4C2.6 9 1.8 13.4 2.2 17.8a19.9 19.9 0 0 0 6 3l1.2-1.7a13 13 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4a13 13 0 0 1-2 1l1.2 1.7a19.9 19.9 0 0 0 6-3c.5-5.1-.8-9.4-3.5-13.4Z";
  assert.ok(points(old).some(([px]) => px > 24.01), "the parser would not have seen the old mark's overflow");
});
