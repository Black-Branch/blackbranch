// The headless browser the look tools share (look.mjs, measure-jitter.mjs): Playwright's Chromium,
// muted, and a page signed out or signed in as one of the throwaway install's made-up accounts.
//
// THE INSTALL. A throwaway install's state folder ($BB_STATE, default ~/blackbranch-preview: the
// standing preview, made by the throwaway tool) holds what a look needs: env/web.env (the site's
// origins) and secrets.env (the made-up accounts' passwords). A password is read from there and
// typed into the sign-in form; it is never printed.
//
// SIGN-IN is the site's REAL one: the site's sign-in page, the account server's (MAS) password
// form, the way back. No sign-in path exists for this tool. The signed-in state is kept in
// $BB_STATE/look-<as>.json (mode 600) and used again while the site still says it is signed in.
//
//   viewer  the install's viewer account (VIEWER_LOCALPART, password VIEWER_PASSWORD)
//   admin   the site admin `throwaway.sh world` makes (ADMIN_LOCALPART, password ADMIN_PASSWORD)
import { createRequire } from "node:module";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const AS = ["signed-out", "viewer", "admin", "newcomer"];

/** A failure in the tools' own words, safe to print. Anything else is printed by its name only:
 *  Playwright's own messages quote the page's elements, and with them its text (a chat line). */
export class LookError extends Error {
  name = "LookError";
}

/** KEY=value lines of an env file (values may be double-quoted); {} when it is not there. */
function envFile(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_0-9]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}

/** The install a look is taken on: its state folder, the site's origin and the origins a page uses. */
export function install(state = process.env.BB_STATE || path.join(homedir(), "blackbranch-preview")) {
  const web = envFile(path.join(state, "env", "web.env"));
  if (!web.SITE_ORIGIN) throw new LookError(`no throwaway install at ${state} (no env/web.env): set BB_STATE`);
  const origins = [web.SITE_ORIGIN, web.SITE_API_ORIGIN, web.MATRIX_HOMESERVER_URL, web.MATRIX_OAUTH_ISSUER]
    .filter(Boolean).map((u) => new URL(u).origin);
  return { state, site: new URL(web.SITE_ORIGIN).origin, origins: [...new Set(origins)] };
}

/** Playwright's Chromium, resolved from `playwright` (a folder whose node_modules hold it; default: the
 *  repository's stream-ingest), headless and muted. Each origin in `secure` is treated as a secure
 *  context, as the browser treats https or localhost: a plain http://<address> origin is not one, and
 *  there the site's sign-in does nothing (measured on the standing preview, 2026-12-11). Chromium's
 *  headless shell ignores that switch, so a look with `secure` origins runs the full Chromium build
 *  in its new headless mode (Playwright's "chromium" channel). */
export async function launch({ playwright, chromium: binary, secure = [] } = {}) {
  const require = createRequire(path.join(path.resolve(playwright ?? path.join(here, "../../stream-ingest")), "package.json"));
  const { chromium } = require("playwright");
  const args = ["--mute-audio", "--autoplay-policy=no-user-gesture-required"];
  if (secure.length) args.push(`--unsafely-treat-insecure-origin-as-secure=${secure.join(",")}`);
  const which = binary ? { executablePath: binary } : secure.length ? { channel: "chromium" } : {};
  return chromium.launch({ headless: true, args, ...which });
}

/** The account `as` names: its localpart and password, from the install's own files. */
function account(inst, as) {
  const secrets = envFile(path.join(inst.state, "secrets.env"));
  const values = envFile(path.join(inst.state, "install.env"));
  const localpart = as === "admin" ? values.ADMIN_LOCALPART || "testadmin"
    : as === "newcomer" ? values.NEWCOMER_LOCALPART || "testnewcomer" : values.VIEWER_LOCALPART || "testviewer";
  const password = as === "admin" ? secrets.ADMIN_PASSWORD : as === "newcomer" ? secrets.NEWCOMER_PASSWORD : secrets.VIEWER_PASSWORD;
  if (!password) throw new LookError(`no password for the ${as} account in ${inst.state}/secrets.env (run throwaway.sh world)`);
  return { localpart, password };
}

const signedIn = async (context, site) => {
  const r = await context.request.get(`${site}/api/auth/session`).catch(() => null);
  const body = r && r.ok() ? await r.json().catch(() => null) : null;
  return Boolean(body?.user);
};

/** A browser context of `viewport`, signed out or signed in as `as`. */
export async function lookContext(browser, inst, as, viewport, extra = {}) {
  if (!AS.includes(as)) throw new LookError(`--as is one of ${AS.join(", ")}`);
  const options = { viewport, deviceScaleFactor: 1, ...extra };
  if (as === "signed-out") return browser.newContext(options);
  const kept = path.join(inst.state, `look-${as}.json`);
  if (existsSync(kept)) {
    const context = await browser.newContext({ ...options, storageState: kept });
    if (await signedIn(context, inst.site)) return context;
    await context.close();
  }
  const context = await browser.newContext(options);
  await signIn(context, inst, account(inst, as));
  writeFileSync(kept, JSON.stringify(await context.storageState()), { mode: 0o600 });
  chmodSync(kept, 0o600);
  return context;
}

/** The site's own sign-in, as a person does it: the site's page, the account server's form, back. */
async function signIn(context, inst, { localpart, password }) {
  const page = await context.newPage();
  await page.goto(`${inst.site}/auth/signin`, { waitUntil: "networkidle", timeout: 60_000 });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => u.origin !== inst.site, { timeout: 30_000 });
  await page.locator('input[name="username"]').fill(localpart);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').first().click();
  // The account server may ask once to let the site use the account.
  for (let i = 0; i < 3; i++) {
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    if (new URL(page.url()).origin === inst.site) break;
    const allow = page.locator('form button[type="submit"]').filter({ hasText: /continue|allow|consent/i }).first();
    if (await allow.count()) await allow.click();
  }
  await page.waitForURL((u) => u.origin === inst.site && !u.pathname.startsWith("/auth/"), { timeout: 60_000 });
  if (!(await signedIn(context, inst.site))) throw new LookError(`the sign-in as @${localpart} did not hold`);
  await page.close();
}
