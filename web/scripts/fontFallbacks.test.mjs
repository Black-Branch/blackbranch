// Task 65 follow-up 3: every vendored family's fallback face can load on every platform. next/font
// wrote `src: local("Arial")` only; Android and Linux have no Arial, the face fails, the text drops to
// the generic family, and the chat re-wraps when the real font lands (prod: a styled name 86 → 60 px).
// The face now names, after Arial (or Times New Roman), the system fonts with the same metrics, and
// keeps next/font's overrides. The faces in fonts.css are exactly what the generator makes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fallbackFace, fallbackMetrics, SAME_METRICS } from "./fontFallbacks.mjs";

const CSS = readFileSync(new URL("../app/fonts/google/fonts.css", import.meta.url), "utf8");
const blocks = [...CSS.matchAll(/@font-face \{\n  font-family: '(.+?) Fallback';\n[^}]*\}/g)].map((m) => ({ family: m[1], text: m[0] }));

test("the scan read the whole file: one fallback face per family whose variable names one", () => {
  assert.ok(blocks.length >= 80, `found ${blocks.length}`);
  assert.ok(CSS.lastIndexOf("@font-face {") < CSS.lastIndexOf(":root {"), "every face sits before the variables block that ends the file");
  const named = new Set([...CSS.matchAll(/^  --font-[a-z0-9-]+: .*'(.+?) Fallback';$/gm)].map((m) => m[1]));
  assert.equal(blocks.length, named.size);
});

test("no fallback face rests on one font a phone may not have", () => {
  for (const b of blocks) {
    const src = /src: (.+);/.exec(b.text)?.[1] ?? "";
    const locals = [...src.matchAll(/local\("([^"]+)"\)/g)].map((m) => m[1]);
    assert.ok(locals.length >= 4, `${b.family}: ${src}`);
    assert.ok(locals.some((l) => SAME_METRICS.Arial.includes(l) && l !== "Arial") || locals.some((l) => SAME_METRICS["Times New Roman"].includes(l) && l !== "Times New Roman"), b.family);
  }
  assert.ok(blocks.filter((b) => b.text.includes('local("Roboto")')).length >= 70, "the sans faces reach Android's Roboto");
});

test("each face is exactly the generator's, with next/font's own overrides", () => {
  for (const b of blocks) assert.equal(b.text, fallbackFace(b.family)?.join("\n"), b.family);
  const m = fallbackMetrics("Alex Brush");
  assert.equal(m?.fallbackFont, "Arial");
  assert.ok((blocks.find((b) => b.family === "Alex Brush")?.text ?? "").includes(`size-adjust: ${m?.sizeAdjust};`));
});
