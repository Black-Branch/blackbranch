// What in the web app can ask the account server for a token, and for which admin powers (task 78,
// round 4's decision that the web process holds NO homeserver admin token, and round 5's S5: the
// scan covers the WHOLE package and every way to reach the capability).
//
// The capability is the site's OAuth client: its secret plus the token endpoint. One file holds it,
// `matrixOAuthClient.ts`, and its `oauthTokenRequest` refuses anything off a closed list at run time
// (matrixOAuthClient.test.ts executes that). This file pins who can reach it at all:
//   1. the files naming the module `matrixOAuthClient` in ANY form — import, `export … from`,
//      `import(…)`, `require(…)` — are exactly the ones below, and none re-exports it;
//   2. `oauthTokenRequest` is named by exactly the sign-in callback, the session refresh, the MAS
//      admin client (and its own module);
//   3. the client's secret is read as a value, and turned into a Basic header, only there;
//   4. the MAS admin scope (in any of its pieces) is named in exactly the MAS admin client, the
//      client's closed list and the throwaway's test helper (which only test files import); the
//      homeserver admin scope (any piece) in no file at all;
//   5. a request to MAS's own token path (`oauth2/token`) is built only by the throwaway's helper and
//      the other providers' clients named below (Discord, PayPal, Twitch, the platform links) — each
//      a different issuer, with its own client.
// The roots are DERIVED: every source file in web/ except what is not ours to read (node_modules,
// build output, dot folders) and the generated copies (*.generated.*, which mirror config/ and are
// checked byte for byte by check-instance-schema). Comments are stripped first: a mention is not a
// request. Each scan ends in a deepEqual against the exact set; the vacuity anchor is at the END.
//
// What a scan cannot see: a module path or a scope assembled from pieces at run time. The closed list
// in oauthTokenRequest is what holds there; this file keeps the list's one door the only door.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

const web = join(import.meta.dirname, "..", "..");
const NOT_OURS = new Set(["node_modules", ".next", "out", "build", "coverage"]);
const SOURCE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
const TEST = /\.test\.(ts|tsx|mts|mjs|js)$/;

/** Every source file in web/, web-relative, with whether it is a test. */
function sources(): { file: string; test: boolean }[] {
  const out: { file: string; test: boolean }[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(join(web, d), { withFileTypes: true })) {
      const p = d ? join(d, e.name) : e.name;
      if (e.isDirectory()) { if (!NOT_OURS.has(e.name) && !e.name.startsWith(".")) walk(p); continue; }
      if (SOURCE.test(e.name) && !/\.generated\./.test(e.name)) out.push({ file: p, test: TEST.test(e.name) });
    }
  };
  walk("");
  return out.sort((a, b) => a.file.localeCompare(b.file));
}
const all = sources();
const roots = [...new Set(all.map((s) => s.file.split("/")[0]))].sort();
const code = new Map(all.filter((s) => !s.test).map((s) => [s.file, stripComments(readFileSync(join(web, s.file), "utf8"))]));
const naming = (re: RegExp) => [...code].filter(([, s]) => re.test(s)).map(([f]) => f);

/** Any string naming the module: import / export-from / import() / require() all carry one. */
const CLIENT_MODULE = /["'`][^"'`\n]*\bmatrixOAuthClient(\.[mc]?[jt]sx?)?["'`]/;

test("the OAuth client's module is named — imported, re-exported, import()ed or require()d — by exactly these files, and none re-exports it", () => {
  assert.deepEqual(naming(CLIENT_MODULE), [
    "app/api/auth/mas-callback/route.ts",
    "app/lib/matrixMasAdmin.ts",
    "app/lib/matrixSession.ts",
    "app/lib/matrixSessionCore.ts",
    "app/lib/matrixSessionUpstream.ts",
    "app/lib/signinRefusal.ts",
  ]);
  assert.deepEqual(naming(/\bexport\s[^;]*?from\s*["'`][^"'`\n]*\bmatrixOAuthClient\b/), [], "nothing passes the client on");
});

test("oauthTokenRequest is named by exactly the sign-in callback, the session refresh and the MAS admin client (and its own module)", () => {
  assert.deepEqual(naming(/\boauthTokenRequest\b/), [
    "app/api/auth/mas-callback/route.ts",
    "app/lib/matrixMasAdmin.ts",
    "app/lib/matrixOAuthClient.ts",
    "app/lib/matrixSession.ts",
  ]);
});

test("the site client's secret is read as a value, and made into a Basic header, only in the OAuth client (the doctor checks only that it is set)", () => {
  assert.deepEqual(naming(/instanceString\(\s*["'`]matrix\.oauth\.clientSecret/), ["app/lib/matrixOAuthClient.ts"]);
  assert.deepEqual(naming(/instanceResolve\(\s*["'`]matrix\.oauth\.clientSecret/), ["app/lib/doctor/doctorFacts.ts"]);
  assert.deepEqual(naming(/\b(MATRIX_OAUTH_CLIENT_SECRET|MAS_CLIENT_SECRET)\b(?!["'`])/), [], "no file reads the secret from the environment itself");
  assert.deepEqual(naming(/\bclientBasicAuth\s*\(/), ["app/lib/matrixAuthMetadata.ts", "app/lib/matrixOAuthClient.ts"]);
});

test("the MAS admin scope (any piece) is named in exactly the MAS admin client, the closed list and the throwaway's helper (imported by tests only); the homeserver admin scope (any piece) in none", () => {
  assert.deepEqual(naming(/urn:mas\b|\bmas:admin\b/), ["app/lib/matrixMasAdmin.ts", "app/lib/matrixOAuthClient.ts", "app/lib/testMasOAuth.ts"]);
  const helperImporters = naming(/["'`][^"'`\n]*\btestMasOAuth(\.ts)?["'`]/);
  assert.ok(helperImporters.every((f) => /(^|\/)test[A-Z][A-Za-z]*\.ts$/.test(f)), `a production file names the throwaway's helper: ${helperImporters}`);
  assert.deepEqual(naming(/urn:synapse\b|\bsynapse:admin\b/), []);
});

test("a request to an `oauth2/token` path is built only by the throwaway's helper and the other providers' own clients", () => {
  assert.deepEqual(naming(/oauth2\/token/), [
    "app/lib/discordIdentity.ts",
    "app/lib/patreonApi.ts", // Patreon's own token client: the creator token's renewal (task 71)
    "app/lib/paypalClient.ts",
    "app/lib/platformOAuth.ts",
    "app/lib/testMasOAuth.ts",
    "app/lib/twitch.ts",
    "app/lib/twitchBot.ts", // the bot's own Twitch account: its connect and its renewal
    "scripts/paypal-live-plan.mjs",
    "scripts/paypal-sandbox-facts.mjs",
  ]);
});

test("vacuity: the scan read the whole package and this file", () => {
  // The roots are derived, so a new top-level folder is read without a change here; these are the
  // ones that hold code today, and every one must have been walked.
  for (const r of ["app", "lib", "scripts", "auth.ts", "proxy.ts", "next.config.ts", "public"]) assert.ok(roots.includes(r), `root ${r} not read`);
  assert.ok(code.size > 1000, `only ${code.size} files read`);
  assert.ok(!all.some((s) => s.file.startsWith("node_modules/") || s.file.includes("/.next/")));
  assert.ok(code.get("app/lib/matrixOAuthClient.ts")?.includes("export async function oauthTokenRequest"));
  assert.match(readFileSync(join(import.meta.dirname, "matrixAdminScopes.wiring.test.ts"), "utf8").trimEnd(), /the scan read the whole package and this file[\s\S]*\}\);$/);
});
