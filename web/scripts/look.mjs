#!/usr/bin/env node
// The look tool: a picture of a real page of a throwaway install (the standing preview by default),
// signed out or signed in as one of its made-up accounts, at one or more sizes. It saves PNGs and
// prints only the boxes asked for (`selector → x y width height`), never a page's or a chat's text.
// Headless and muted. Sign-in and the install: look-signin.mjs.
//
//   node scripts/look.mjs --url <path> --as signed-out|viewer|admin|newcomer --size 1440x900,390x844
//     [--box <selector> …] [--click <selector> …] [--type <selector>=<text> …] [--wait <ms>]
//     --out <dir> [--name <file prefix>] [--wait <ms>] [--playwright <dir>] [--chromium <binary>]
//
// --click and --type act on the page in the order given, before the picture (a tab to open, a
// search to type). Selectors are Playwright's (CSS, `role=tab[name="VODs"]`, `text=…`).
//
//   node scripts/look.mjs --list <shots.json> --out <dir> [--only <name prefix>]
//
// A shot list: one JSON array, each shot { name, url, as, look?, size?, steps? }, taken in order,
// each in a fresh browser (nothing one shot opened or folded carries into the next), at its sizes
// (default both). The same list run again takes the same pictures, by the same names: the way a
// before-and-after is made. A step is a string: "click <sel>", "type <sel>=<text>" (then Enter),
// "fill <sel>=<text>" (no Enter), "hover <sel>", "show <sel>" (scrolled into view), "key <key>",
// "wait <ms>", and three that print what they measure: "press <sel>" (the box before, and 300 ms into
// a held press: a pressed card's dip; the picture is taken while it is held), "drag <sel>=<dx>,<dy>"
// (held, moved in steps, let go), "mark <sel>" then "same <sel>" (whether the element found now is
// the very one marked: a part that was rebuilt is not). A shot with "motion": "reduce" runs with the
// person's reduced-motion setting on. A step that starts "phone:" runs only below 700 px wide, "desktop:" only from 700
// (the phone layout reaches some places another way).
// A look is set the way the person sets it, through the made-up viewer's own saved settings
// (PUT /api/me/settings, both device classes, as the Settings window saves them): "default",
// "light" (a light page background), "card" (a picked dark Card colour) or "card-light" (a picked
// light one); signed out, where nothing is
// saved on the server, the same values go into the browser's own store, where the site keeps a
// guest's settings. For the admin a look is set the same way for that one shot, and the admin's own
// settings are put back as found right after it, so the admin's other shots are untouched. Every
// viewer shot starts from the same saved settings, the site's own (Home's layout as the site lays
// it out, nothing folded) plus its look, so a fold one shot made is not in the next; the run sets
// the viewer's settings back to how it found them when it ends.
// The install's origins are treated as secure contexts, as the owner's browser is told to treat them
// (a plain http://<address> origin is not one, and the site's sign-in does nothing there).
// BB_STATE names another install.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { install, launch, lookContext, LookError } from "./look-signin.mjs";

/** argv → { key: [values…] }: a flag may repeat; a flag with no value is "1". */
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new LookError(`unexpected argument: ${a}`);
    const value = argv[i + 1] === undefined || argv[i + 1].startsWith("--") ? "1" : argv[++i];
    (out[a.slice(2)] ??= []).push(value);
  }
  return out;
}

/** "1440x900,390x844" → [{ width, height }, …]. */
function parseSizes(raw) {
  return raw.split(",").map((s) => {
    const m = /^(\d{2,5})x(\d{2,5})$/.exec(s.trim());
    if (!m) throw new LookError(`a size is WIDTHxHEIGHT, got "${s}"`);
    return { width: Number(m[1]), height: Number(m[2]) };
  });
}

async function step(what, act) {
  try { await act(); } catch (e) { throw new LookError(`${what}: not done (${e instanceof Error ? e.name : "error"})`); }
}

/** The looks a shot list may ask for: the settings each one sets on top of the viewer's own. */
const LOOKS = {
  default: {},
  light: { theme_bgStart: "#ece8df", theme_bgEnd: "#d9d3c6" },
  card: { theme_cardColor: "#3b2f55" },
  "card-light": { theme_cardColor: "#ece4cf" },
};
const DEVICE_CLASSES = ["desktop", "mobile"];

/** The viewer's saved settings, read and written through the site's own route. */
async function settingsIo(context, site) {
  const at = (dc) => `${site}/api/me/settings?device_class=${dc}`;
  return {
    async read() {
      const out = {};
      for (const dc of DEVICE_CLASSES) {
        const r = await context.request.get(at(dc));
        if (!r.ok()) throw new LookError(`reading the viewer's settings: ${r.status()}`);
        out[dc] = (await r.json())?.settings ?? {};
      }
      return out;
    },
    async write(blobs) {
      for (const dc of DEVICE_CLASSES) {
        const r = await context.request.put(at(dc), { data: { settings: blobs[dc] }, headers: { Origin: site } });
        if (!r.ok()) throw new LookError(`saving the viewer's settings: ${r.status()}`);
      }
    },
  };
}

/** What every viewer shot starts from: the site's own settings ("" = the site's Home layout), and a look. */
const startFrom = (look) => ({ home_grid: "", settingsVersion: "3", ...LOOKS[look] });

/** One step of a shot ("click <sel>", "type <sel>=<text>", …) on the page. */
async function runStep(page, step0, width) {
  const only = /^(phone|desktop):\s*/.exec(step0);
  if (only && (only[1] === "phone") !== width < 700) return;
  const raw = only ? step0.slice(only[0].length) : step0;
  const sp = raw.indexOf(" ");
  const verb = sp < 0 ? raw : raw.slice(0, sp);
  const arg = sp < 0 ? "" : raw.slice(sp + 1);
  const pair = () => { const at = arg.lastIndexOf("="); return [arg.slice(0, at), arg.slice(at + 1)]; };
  await step(raw, async () => {
    if (verb === "click") await page.locator(arg).first().click({ timeout: 15_000 });
    else if (verb === "hover") await page.locator(arg).first().hover({ timeout: 15_000 });
    else if (verb === "show") await page.locator(arg).first().scrollIntoViewIfNeeded({ timeout: 15_000 });
    else if (verb === "type" || verb === "fill") {
      const [sel, text] = pair();
      await page.locator(sel).first().fill(text, { timeout: 15_000 });
      if (verb === "type") await page.keyboard.press("Enter");
    } else if (verb === "key") await page.keyboard.press(arg);
    else if (verb === "press") {
      const el = page.locator(arg).first();
      const box = async () => el.evaluate((n) => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10); });
      const before = await box();
      await el.hover({ timeout: 15_000 });
      await page.mouse.down();
      await page.waitForTimeout(300);
      const held = await box();
      console.log(`  press ${arg}: ${before.join(" ")} → held ${held.join(" ")} (each edge in ${Math.round(((before[2] - held[2]) / 2) * 10) / 10} px)`);
    } else if (verb === "drag") {
      const at = arg.lastIndexOf("=");
      const [dx, dy] = arg.slice(at + 1).split(",").map(Number);
      const r = await page.locator(arg.slice(0, at)).first().boundingBox({ timeout: 15_000 });
      if (!r) throw new LookError("not shown");
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await page.mouse.down();
      await page.mouse.move(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy, { steps: 12 });
      await page.waitForTimeout(300);
      await page.mouse.up();
    } else if (verb === "mark") await page.locator(arg).first().evaluate((n) => { window.__lookMark = n; });
    else if (verb === "same") {
      const same = await page.locator(arg).first().evaluate((n) => n === window.__lookMark && n.isConnected);
      console.log(`  same ${arg}: ${same ? "the same element (not rebuilt)" : "a new element (rebuilt)"}`);
    }
    else if (verb === "wait") await page.waitForTimeout(Number(arg));
    else throw new LookError(`unknown step: ${raw}`);
  });
  await page.waitForTimeout(400);
}

async function runList(a, one) {
  const list = JSON.parse(readFileSync(one("list"), "utf8"));
  if (!Array.isArray(list)) throw new LookError("a shot list is a JSON array");
  const out = one("out");
  if (!out) throw new LookError("--list needs --out <dir>");
  const only = one("only", "");
  const inst = install();
  mkdirSync(out, { recursive: true });
  const names = new Set();
  for (const shot of list) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(shot.name ?? "")) throw new LookError(`a shot's name is lower-case letters, digits and dashes: ${shot.name}`);
    if (names.has(shot.name)) throw new LookError(`two shots are named ${shot.name}`);
    names.add(shot.name);
    if (!LOOKS[shot.look ?? "default"]) throw new LookError(`${shot.name}: no look "${shot.look}"`);
    if ((shot.look ?? "default") !== "default" && !["viewer", "admin", "signed-out"].includes(shot.as)) throw new LookError(`${shot.name}: a look is set as the viewer, the admin or signed out`);
  }
  const browser = await launch({ playwright: one("playwright"), chromium: one("chromium"), secure: inst.origins });
  let viewerCtx = null; let io = null; let found = null; let adminCtx = null; let adminIo = null; let adminFound = null;
  try {
    if (list.some((s) => s.as === "admin" && (s.look ?? "default") !== "default")) {
      adminCtx = await lookContext(browser, inst, "admin", { width: 1440, height: 900 });
      adminIo = await settingsIo(adminCtx, inst.site);
      adminFound = await adminIo.read();
    }
    if (list.some((s) => s.as === "viewer")) {
      viewerCtx = await lookContext(browser, inst, "viewer", { width: 1440, height: 900 });
      io = await settingsIo(viewerCtx, inst.site);
      found = await io.read();
    }
    for (const shot of list) {
      if (only && !shot.name.startsWith(only)) continue;
      const look = shot.look ?? "default";
      const target = new URL(shot.url, inst.site);
      if (target.origin !== inst.site) throw new LookError(`${shot.name}: the url is a path on ${inst.site}`);
      for (const viewport of parseSizes(shot.size ?? one("size", "1440x900,390x844"))) {
        const file = path.join(out, `${shot.name}-${viewport.width}x${viewport.height}.png`);
        if (io && shot.as === "viewer") await io.write({ desktop: startFrom(look), mobile: startFrom(look) });
        const adminLook = adminIo && shot.as === "admin" && look !== "default";
        if (adminLook) await adminIo.write({ desktop: { ...adminFound.desktop, ...LOOKS[look] }, mobile: { ...adminFound.mobile, ...LOOKS[look] } });
        const context = await lookContext(browser, inst, shot.as, viewport, shot.motion === "reduce" ? { reducedMotion: "reduce" } : {});
        try {
          if (shot.as === "signed-out" && look !== "default") {
            await context.addInitScript((values) => { for (const [k, v] of Object.entries(values)) localStorage.setItem(k, v); }, LOOKS[look]);
          }
          const page = await context.newPage();
          await step(`${shot.name}: open the page`, () => page.goto(target.href, { waitUntil: "load", timeout: 90_000 }));
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          for (const raw of shot.steps ?? []) await runStep(page, raw, viewport.width);
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          await page.waitForTimeout(Number(one("wait", "1500")));
          await page.screenshot({ path: file });
          console.log(`${shot.name} ${viewport.width}x${viewport.height} → ${file}`);
        } catch (e) {
          // One shot that cannot be taken is named and the run goes on: the list is the record.
          console.log(`${shot.name} ${viewport.width}x${viewport.height} → NOT TAKEN: ${e instanceof LookError ? e.message : e instanceof Error ? e.name : "error"}`);
        } finally {
          await context.close();
          if (adminLook) await adminIo.write(adminFound).catch(() => console.error("the admin's settings were not set back"));
        }
      }
    }
  } finally {
    if (io && found) await io.write(found).catch(() => console.error("the viewer's settings were not set back"));
    if (viewerCtx) await viewerCtx.close();
    if (adminCtx) await adminCtx.close();
    await browser.close();
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const one = (k, d) => a[k]?.[a[k].length - 1] ?? d;
  if (a.list) return runList(a, one);
  const url = one("url");
  const out = one("out");
  if (!url || !out) throw new LookError("usage: look.mjs --url <path> --as signed-out|viewer|admin|newcomer --size WxH[,WxH] --out <dir>");
  const as = one("as", "signed-out");
  const sizes = parseSizes(one("size", "1440x900,390x844"));
  const inst = install();
  const target = new URL(url, inst.site);
  if (target.origin !== inst.site) throw new LookError(`--url is a path on ${inst.site}`);
  mkdirSync(out, { recursive: true });
  const name = one("name", (target.pathname.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "home") + `-${as}`);

  const browser = await launch({ playwright: one("playwright"), chromium: one("chromium"), secure: inst.origins });
  try {
    for (const viewport of sizes) {
      const context = await lookContext(browser, inst, as, viewport);
      const page = await context.newPage();
      // A playing video keeps the network busy: the page's load, then at most 10 s for quiet.
      await step("open the page", () => page.goto(target.href, { waitUntil: "load", timeout: 90_000 }));
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      for (const sel of a.click ?? []) await step(`--click ${sel}`, () => page.locator(sel).first().click({ timeout: 15_000 }));
      for (const pair of a.type ?? []) {
        const at = pair.lastIndexOf("="); // the selector may hold "=", the text may not
        await step(`--type ${pair.slice(0, at)}`, () => page.locator(pair.slice(0, at)).first().fill(pair.slice(at + 1), { timeout: 15_000 }));
        await page.keyboard.press("Enter");
      }
      await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(Number(one("wait", "1500")));
      const file = path.join(out, `${name}-${viewport.width}x${viewport.height}.png`);
      await page.screenshot({ path: file });
      console.log(`${viewport.width}x${viewport.height} → ${file}`);
      for (const sel of a.box ?? []) {
        const b = await page.locator(sel).first().boundingBox({ timeout: 5_000 }).catch(() => null);
        console.log(`  ${sel} → ${b ? [b.x, b.y, b.width, b.height].map((v) => Math.round(v)).join(" ") : "not shown"}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof LookError ? e.message : `look failed: ${e instanceof Error ? e.name : "error"}`);
    process.exit(1);
  });
}
