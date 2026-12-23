#!/usr/bin/env node
// Reduced motion, checked in a real browser: with the system's "reduce motion"
// on, a pressed button does not dip (`.press`, globals.css) and a hovered rail
// tab's icon does not lift (chrome.css). jsdom applies no rule inside
// `@media` and has no :hover or :active, so the test kit cannot see either;
// this drives headless Chromium with `emulateMedia({ reducedMotion })`.
//
// It runs both ways on the same page, so a pass is never vacuous: with motion
// allowed the press must dip and the icon must lift (the check can see them),
// and with motion reduced both must be gone. It fails when it found no
// pressable button or no rail tab to check.
//
// HOW TO RUN. Start the site (`npm run dev`, made-up settings), then:
//   node scripts/check-reduced-motion.mjs --url http://localhost:3000/
//     [--playwright <folder whose node_modules hold playwright>] [--chromium <browser binary>]
// Exit 0 = both rules hold; 1 = a rule broke (each failure named).

import path from "node:path";
import { fileURLToPath } from "node:url";
import { args, launchBrowser } from "./measure-jitter.mjs";

async function measure(page, reducedMotion) {
  await page.emulateMedia({ reducedMotion });
  const pause = (ms) => page.waitForTimeout(ms);
  const out = { presses: [], lifts: [] };

  // A press: hold 200 ms, read the button's drawn width against its laid-out width.
  const presses = page.locator("[data-bar] .press:visible");
  for (let i = 0; i < (await presses.count()); i++) {
    const el = presses.nth(i);
    const box = await el.boundingBox();
    if (!box || box.width === 0) continue;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await pause(300);
    await page.evaluate(() => { window.__swallow = true; });
    await page.mouse.down();
    await pause(200);
    const ratio = await el.evaluate((e) => Math.round((e.getBoundingClientRect().width / e.offsetWidth) * 1000) / 1000);
    await page.mouse.up();
    await page.evaluate(() => { window.__swallow = false; });
    out.presses.push({ name: (await el.getAttribute("aria-label")) ?? (await el.getAttribute("class")), ratio });
  }

  // A hover on each rail tab: the icon's computed transform once the hover has settled.
  const tabs = page.locator(".chrome-iconrail .chrome-tab:visible");
  for (let i = 0; i < (await tabs.count()); i++) {
    const tab = tabs.nth(i);
    const box = await tab.boundingBox();
    if (!box) continue;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await pause(300);
    const transform = await tab.locator(".chrome-iconrail-icon").first().evaluate((e) => getComputedStyle(e).transform);
    out.lifts.push({ name: (await tab.getAttribute("aria-label")) ?? (await tab.textContent()), transform });
  }
  await page.mouse.move(1, 1);
  return out;
}

/** The failures, for one run: `reduced` says which way the rules must hold. */
export function judgeReducedMotion(run, reduced) {
  const fails = [];
  if (run.presses.length === 0) fails.push("no pressable button was found");
  if (run.lifts.length === 0) fails.push("no rail tab was found");
  for (const p of run.presses) {
    if (reduced && p.ratio !== 1) fails.push(`reduced motion: "${p.name}" dips to ${p.ratio}`);
    if (!reduced && !(p.ratio < 1)) fails.push(`motion allowed: "${p.name}" does not dip (${p.ratio}), so the reduced run proves nothing`);
  }
  for (const l of run.lifts) {
    if (reduced && l.transform !== "none") fails.push(`reduced motion: the "${l.name}" icon lifts (${l.transform})`);
    if (!reduced && l.transform === "none") fails.push(`motion allowed: the "${l.name}" icon does not lift, so the reduced run proves nothing`);
  }
  return fails;
}

async function main() {
  const a = args(process.argv.slice(2));
  const browser = await launchBrowser(a);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(a.url ?? "http://localhost:3000/", { waitUntil: "networkidle", timeout: 120_000 }).catch(() => {});
  // Clicks are swallowed while a press is held: nothing navigates or folds.
  await page.evaluate(() => addEventListener("click", (e) => { if (window.__swallow) { e.preventDefault(); e.stopImmediatePropagation(); } }, true));
  const unfold = page.locator('button[aria-label="Unfold player"]:visible').first();
  if (await unfold.count()) { await unfold.click(); await page.waitForTimeout(800); }

  const fails = [];
  for (const reduced of [false, true]) {
    const run = await measure(page, reduced ? "reduce" : "no-preference");
    console.log(`${reduced ? "reduced motion" : "motion allowed"}: presses ${run.presses.map((p) => `${p.name} ${p.ratio}`).join(", ")}`);
    console.log(`${reduced ? "reduced motion" : "motion allowed"}: icons ${run.lifts.map((l) => `${l.name} ${l.transform}`).join(", ")}`);
    fails.push(...judgeReducedMotion(run, reduced));
  }
  await browser.close();
  for (const f of fails) console.error(`FAIL ${f}`);
  process.exit(fails.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
