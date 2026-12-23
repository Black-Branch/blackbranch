#!/usr/bin/env node
// The jitter meter: drives a page in a headless browser, frame by frame, and
// reports what moves that should not.
//
// For every control in a bar it hovers, then presses (a 40 ms click and a
// 400 ms hold, with the click itself swallowed so nothing navigates); it
// opens and closes every fold (a button named "Fold …" / "Unfold …"); it drags
// every divider (an element whose cursor is col-resize or row-resize) and back.
// During each run it records, on every animation frame, the box of every
// element on the page and every running animation, then reports:
//   - the elements other than the acted-on one (and what it holds) whose box
//     changed, named by the outermost one that moved (a grown row, not each
//     child it pushed);
//   - every animation of a property that changes layout (width, max-width,
//     padding, grid-template-rows, …) or of a custom property;
//   - for a press, how deep the pressed control dipped (its narrowest width
//     against its rest width), for the short click and the long hold.
// A fold or a divider moves what is below or beside it by design; the meter
// reports it as measured and judges nothing.
//
// HOW TO RUN. Start the site (`npm run dev`, made-up settings), then:
//   node scripts/measure-jitter.mjs --url http://localhost:3000/ [--size 1440x900]
//     [--as signed-out|viewer|admin: a page of the standing preview, --url a path on it;
//      sign-in as look.mjs does it, through look-signin.mjs]
//     [--playwright <a folder whose node_modules hold playwright>] [--chromium <browser binary>]
//     [--out report.json] [--only hover,press,fold,drag]
// Playwright is not a dependency of web; by default it is resolved from the
// repository's stream-ingest package, which has it.

import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { movedElements, movedRoots, pressDepth, propKind } from "./jitter-meter-lib.mjs";
import { install, launch, lookContext } from "./look-signin.mjs";


export function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "1" : argv[++i];
  }
  return out;
}

/** Playwright's Chromium, resolved from `--playwright` (default: the repository's stream-ingest). */
export async function launchBrowser(a) {
  return launch({ playwright: a.playwright, chromium: a.chromium, secure: a.as ? install().origins : [] });
}

// Runs inside the page: the recorder. Installed once per load as window.__jm.
function installRecorder() {
  const describe = (el) => {
    const label = el.getAttribute("aria-label") || el.getAttribute("data-bar") || el.getAttribute("title") || "";
    const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls ? `.${cls}` : ""}${label ? ` "${label.slice(0, 40)}"` : ""}`;
  };
  const jm = {
    list: [], parents: [], frames: [], widths: [], anims: new Map(), running: false, target: null,
    index() {
      jm.list = [...document.querySelectorAll("body *")].filter((e) => !e.closest("nextjs-portal"));
      const at = new Map(jm.list.map((e, i) => [e, i]));
      jm.parents = jm.list.map((e) => at.get(e.parentElement) ?? -1);
      return jm.list.length;
    },
    snap() {
      return jm.list.map((e) => {
        if (!e.isConnected) return null;
        const b = e.getBoundingClientRect();
        return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 100) / 100);
      });
    },
    start(targetIndex) {
      jm.index();
      // The acted-on control is what carries the press when one holds it (a
      // rail tab's pill is its item): that is what dips, and what it holds.
      const marked = targetIndex >= 0 ? document.querySelector("[data-jm-target]") : null;
      jm.target = marked ? (marked.closest(".press") ?? marked) : null;
      jm.frames = [jm.snap()];
      jm.widths = jm.target ? [jm.target.getBoundingClientRect().width] : [];
      jm.anims = new Map();
      jm.running = true;
      const tick = () => {
        if (!jm.running) return;
        jm.frames.push(jm.snap());
        if (jm.target) jm.widths.push(jm.target.getBoundingClientRect().width);
        for (const a of document.getAnimations()) {
          const el = a.effect?.target;
          const props = a.transitionProperty ? [a.transitionProperty]
            : (a.effect?.getKeyframes?.() ?? []).flatMap((k) => Object.keys(k)).filter((p) => !["offset", "computedOffset", "easing", "composite"].includes(p));
          for (const p of props) {
            const prop = p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
            const key = `${prop} @ ${el ? describe(el) : "?"}`;
            jm.anims.set(key, prop);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    stop() {
      jm.running = false;
      const skip = [];
      jm.list.forEach((e, i) => { if (jm.target && jm.target.contains(e)) skip.push(i); });
      return { frames: jm.frames, widths: jm.widths, parents: jm.parents, skip, names: jm.list.map(describe), anims: [...jm.anims] };
    },
    // Controls, folds and dividers, each marked so the driver can find it again.
    discover() {
      const seen = (e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); return b.width > 0 && b.height > 0 && s.visibility !== "hidden" && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth; };
      const mark = (els, kind) => els.filter(seen).map((e, i) => { e.setAttribute(`data-jm-${kind}`, String(i)); return { kind, i, name: describe(e) }; });
      const all = [...document.querySelectorAll("body *")].filter((e) => !e.closest("nextjs-portal"));
      const controls = [...document.querySelectorAll("[data-bar] button, [data-bar] a[href], [data-bar] [role=tab]")];
      const folds = [...document.querySelectorAll("button[aria-label]")].filter((e) => /^(Fold|Unfold) /.test(e.getAttribute("aria-label")));
      const dividers = all.filter((e) => ["col-resize", "row-resize"].includes(getComputedStyle(e).cursor) && !(e.parentElement && ["col-resize", "row-resize"].includes(getComputedStyle(e.parentElement).cursor)));
      // Dividers before folds: a folded panel takes its divider with it.
      return [...mark(controls, "control"), ...mark(dividers, "divider"), ...mark(folds, "fold")];
    },
    // A point over nothing that reacts to a hover, to rest the mouse on.
    neutral() {
      for (let y = innerHeight - 4; y > 0; y -= 23) for (let x = 4; x < innerWidth; x += 37) {
        const e = document.elementFromPoint(x, y);
        if (e && !e.closest("button, a, input, textarea, select, [role], [data-bar], [contenteditable], nextjs-portal") && getComputedStyle(e).cursor !== "col-resize" && getComputedStyle(e).cursor !== "row-resize") return [x, y];
      }
      return [1, 1];
    },
  };
  window.__jm = jm;
  // While a press is measured, its click does nothing (no navigation, no menu).
  window.addEventListener("click", (e) => { if (window.__jmSwallow) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}

function judge(raw) {
  const skip = new Set(raw.skip);
  const moved = movedElements(raw.frames, skip);
  const roots = movedRoots(moved, raw.parents).map((i) => ({ element: raw.names[i], ...moved.get(i) }));
  const animated = raw.anims.filter(([, prop]) => propKind(prop)).map(([key, prop]) => ({ animation: key, kind: propKind(prop) }));
  return { frames: raw.frames.length, movedCount: moved.size, moved: roots, layoutAnimations: animated };
}

async function main() {
  const a = args(process.argv.slice(2));
  const [w, h] = (a.size ?? "1440x900").split("x").map(Number);
  const only = new Set((a.only ?? "hover,press,fold,drag").split(","));
  const browser = await launchBrowser(a);
  // --as: a page of the throwaway install (look-signin.mjs), signed out or in; --url is then a path on it.
  const inst = a.as ? install() : null;
  const url = inst ? new URL(a.url ?? "/", inst.site).href : a.url ?? "http://localhost:3000/";
  const page = inst
    ? await (await lookContext(browser, inst, a.as, { width: w, height: h })).newPage()
    : await browser.newPage({ viewport: { width: w, height: h } });
  const pause = (ms) => page.waitForTimeout(ms);

  async function load() {
    await page.goto(url, { waitUntil: "networkidle", timeout: 120_000 }).catch(() => {});
    await page.evaluate(installRecorder);
    // An offline visit folds the player: open it, so its bars are measured too.
    const unfold = page.locator('button[aria-label="Unfold player"]:visible').first();
    if (await unfold.count()) { await unfold.click(); await pause(800); }
  }
  async function rest() {
    const [x, y] = await page.evaluate(() => window.__jm.neutral());
    await page.mouse.move(x, y);
    await pause(400);
  }
  async function record(target, act) {
    await page.evaluate((sel) => {
      document.querySelectorAll("[data-jm-target]").forEach((e) => e.removeAttribute("data-jm-target"));
      if (sel) document.querySelector(sel)?.setAttribute("data-jm-target", "");
      window.__jm.start(sel ? 0 : -1);
    }, target);
    await act();
    return page.evaluate(() => window.__jm.stop());
  }

  await load();
  const items = await page.evaluate(() => window.__jm.discover());
  const report = { url, size: `${w}x${h}`, runs: [] };

  for (const item of items) {
    const sel = `[data-jm-${item.kind}="${item.i}"]`;
    const el = page.locator(sel).first();
    if (!(await el.count())) continue;
    const box = await el.boundingBox();
    if (!box) continue;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    if (item.kind === "control") {
      if (only.has("hover")) {
        await rest();
        const raw = await record(sel, async () => { await page.mouse.move(cx, cy); await pause(450); await page.mouse.move(...(await page.evaluate(() => window.__jm.neutral()))); await pause(350); });
        report.runs.push({ run: "hover", control: item.name, ...judge(raw) });
      }
      if (only.has("press")) {
        const depths = {};
        for (const hold of [40, 400]) {
          await page.mouse.move(cx, cy);
          await pause(400); // the hover settles first: only the press is measured
          await page.evaluate(() => { window.__jmSwallow = true; });
          const raw = await record(sel, async () => { await page.mouse.down(); await pause(hold); await page.mouse.up(); await pause(300); });
          await page.evaluate(() => { window.__jmSwallow = false; });
          depths[`${hold}ms`] = pressDepth(raw.widths);
          // The 40 ms click gives its depth; the long hold is the run reported.
          if (hold === 400) report.runs.push({ run: "press", control: item.name, depth: depths, ...judge(raw) });
        }
        await rest();
      }
    } else if (item.kind === "fold" && only.has("fold")) {
      await rest();
      // The toggle renames itself ("Fold x" ⇄ "Unfold x") and may move: found by its new name.
      const label = await el.getAttribute("aria-label");
      const thing = label.replace(/^(Fold|Unfold) /, "");
      const back = label.startsWith("Fold ") ? [`Unfold ${thing}`, `Open ${thing}`, `Show ${thing}`] : [`Fold ${thing}`];
      for (const [step, names] of [["toggle", [label]], ["toggle back", back]]) {
        const button = page.locator(names.map((n) => `button[aria-label="${n}"]:visible`).join(", ")).first();
        const name = (await button.count()) ? await button.getAttribute("aria-label") : "";
        if (!(await button.count())) break;
        const raw = await record(null, async () => { await button.click({ timeout: 3000 }).catch(() => {}); await pause(700); });
        report.runs.push({ run: `fold ${step}`, control: name, ...judge(raw) });
      }
      await rest();
    } else if (item.kind === "divider" && only.has("drag")) {
      await rest();
      const across = (await el.evaluate((e) => getComputedStyle(e).cursor)) === "col-resize";
      for (const dir of [1, -1]) {
        const b2 = await page.locator(sel).first().boundingBox();
        if (!b2) break;
        const sx = b2.x + b2.width / 2;
        const sy = b2.y + b2.height / 2;
        const raw = await record(sel, async () => {
          await page.mouse.move(sx, sy);
          await page.mouse.down();
          for (let s = 1; s <= 40; s++) { await page.mouse.move(sx + (across ? -3 * s * dir : 0), sy + (across ? 0 : -3 * s * dir)); await pause(16); }
          await page.mouse.up();
          await pause(300);
        });
        report.runs.push({ run: dir > 0 ? "drag" : "drag back", control: item.name, ...judge(raw) });
      }
    }
  }

  await browser.close();
  if (a.out) writeFileSync(a.out, JSON.stringify(report, null, 1));
  for (const r of report.runs) {
    const flags = [];
    if (r.moved.length) flags.push(`moves ${r.movedCount} other element(s): ${r.moved.slice(0, 4).map((m) => `${m.element} (${m.frames} frames, ${m.maxDelta}px)`).join("; ")}`);
    if (r.layoutAnimations.length) flags.push(`animates ${r.layoutAnimations.map((x) => x.animation).slice(0, 4).join("; ")}`);
    if (r.depth) flags.push(`press depth ${r.depth["40ms"]} / ${r.depth["400ms"]}`);
    console.log(`${r.run.padEnd(12)} ${r.control}${flags.length ? `\n    ${flags.join("\n    ")}` : "  — nothing moves"}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
