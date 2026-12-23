#!/usr/bin/env node
// Before and after, by pixels: for every picture name in both folders (the look tool's --list run
// twice, into before/ and after/), how much of the picture changed and where. Prints one line per
// pair, `name  changed%  regions: x y w h; …` (the regions are the changed areas merged on a 24 px
// grid, largest first), and writes `<diff>/<name>` with the after picture dimmed and every changed
// pixel in red, to look at beside the two. A pixel counts as changed when a colour channel moved by
// more than --threshold (default 24 of 255), so font smoothing alone does not count.
//
//   node scripts/look-compare.mjs --before <dir> --after <dir> --diff <dir> [--threshold 24]
//     [--playwright <dir>] [--chromium <binary>]
//
// The decoding and counting run in a headless browser's canvas (this machine has no image library).
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, LookError } from "./look-signin.mjs";

const CELL = 24;

/** Runs in the page: both pictures' data URLs → counts, grid of changed cells, the diff picture. */
async function diffInPage({ a, b, threshold, cell }) {
  const load = (src) => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = src; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
  const read = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data; };
  const da = read(ia), db = read(ib);
  const out = new OffscreenCanvas(w, h); const ox = out.getContext("2d");
  ox.drawImage(ib, 0, 0);
  const od = ox.getImageData(0, 0, w, h); const o = od.data;
  const cols = Math.ceil(w / cell), rows = Math.ceil(h / cell);
  const grid = new Uint8Array(cols * rows);
  let changed = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const moved = Math.abs(da[i] - db[i]) > threshold || Math.abs(da[i + 1] - db[i + 1]) > threshold || Math.abs(da[i + 2] - db[i + 2]) > threshold;
    if (moved) { changed++; grid[Math.floor(y / cell) * cols + Math.floor(x / cell)] = 1; o[i] = 255; o[i + 1] = 0; o[i + 2] = 0; }
    else { o[i] = o[i] * 0.35; o[i + 1] = o[i + 1] * 0.35; o[i + 2] = o[i + 2] * 0.35; }
  }
  ox.putImageData(od, 0, 0);
  // Changed cells joined into regions (8-neighbour), each as its bounding box.
  const seen = new Uint8Array(cols * rows); const regions = [];
  for (let s = 0; s < grid.length; s++) {
    if (!grid[s] || seen[s]) continue;
    let x0 = cols, y0 = rows, x1 = 0, y1 = 0, n = 0; const stack = [s]; seen[s] = 1;
    while (stack.length) {
      const c = stack.pop(); const cx = c % cols, cy = Math.floor(c / cols); n++;
      x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const k = ny * cols + nx; if (grid[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    regions.push({ x: x0 * cell, y: y0 * cell, w: Math.min(w, (x1 + 1) * cell) - x0 * cell, h: Math.min(h, (y1 + 1) * cell) - y0 * cell, n });
  }
  regions.sort((p, q) => q.w * q.h - p.w * p.h);
  const blob = await out.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { w, h, sizeMoved: ia.width !== ib.width || ia.height !== ib.height, changed, total: w * h, regions, png: btoa(bin) };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const before = opt("before"), after = opt("after"), diff = opt("diff");
  if (!before || !after || !diff) throw new LookError("usage: look-compare.mjs --before <dir> --after <dir> --diff <dir> [--threshold 24]");
  const threshold = Number(opt("threshold", "24"));
  mkdirSync(diff, { recursive: true });
  const names = readdirSync(before).filter((f) => f.endsWith(".png")).sort();
  const browser = await launch({ playwright: opt("playwright"), chromium: opt("chromium") });
  try {
    const page = await browser.newPage();
    for (const name of names) {
      if (!existsSync(path.join(after, name))) { console.log(`${name}  no after picture`); continue; }
      const url = (dir) => `data:image/png;base64,${readFileSync(path.join(dir, name)).toString("base64")}`;
      const r = await page.evaluate(diffInPage, { a: url(before), b: url(after), threshold, cell: CELL });
      writeFileSync(path.join(diff, name), Buffer.from(r.png, "base64"));
      const pct = ((100 * r.changed) / r.total).toFixed(2);
      const regions = r.regions.slice(0, 8).map((g) => `${g.x} ${g.y} ${g.w} ${g.h}`).join("; ");
      console.log(`${name}  ${pct}%${r.sizeMoved ? "  (sizes differ)" : ""}  regions ${r.regions.length}${regions ? `: ${regions}` : ""}`);
    }
    for (const name of readdirSync(after).filter((f) => f.endsWith(".png") && !names.includes(f)).sort()) console.log(`${name}  no before picture`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof LookError ? e.message : `compare failed: ${e instanceof Error ? e.message : "error"}`);
    process.exit(1);
  });
}
