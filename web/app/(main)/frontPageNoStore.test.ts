// `/` is made per request for one person: its first paint carries that person's own card (the
// session's id), the phone-or-computer guess from their cookie, and their Home layout. Next sends
// `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` on it because the page
// reads the request (session, cookies, headers), and there is NO `Vary` on Cookie or User-Agent.
// That header is the only thing between one person's first paint and a shared cache, so nothing
// may make the page static or give it an HTML cache rule (task 65 security read).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test "app/(main)/frontPageNoStore.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../lib/testSource.ts";
// next.config.ts imports its siblings without extensions; the repo loader resolves them.
import "../lib/testTsx.ts";

const read = (p: string) => stripComments(readFileSync(join(process.cwd(), p), "utf8"));
const page = read("app/(main)/page.tsx");

test("the page reads the request, so Next renders it per request with no-store", () => {
  assert.match(page, /const sessionP = auth\(\);/);
  assert.match(page, /Promise\.all\(\[cookies\(\), headers\(\)\]\)/);
  assert.match(page, /export default async function StreamPage\(\{ searchParams \}: PageProps\)/);
});

test("nothing makes / static or cached: no segment config, no cache directive, in the page or its layouts", () => {
  for (const f of ["app/(main)/page.tsx", "app/(main)/layout.tsx", "app/layout.tsx"]) {
    const src = read(f);
    assert.doesNotMatch(src, /export const (dynamic|revalidate|fetchCache|dynamicParams)\b/, `${f}: a segment config`);
    assert.doesNotMatch(src, /["']use cache["']/, `${f}: "use cache"`);
    assert.doesNotMatch(src, /generateStaticParams/, `${f}: static params`);
  }
});

test("no header rule in next.config can give / a Cache-Control", async () => {
  const { default: config } = await import("../../next.config.ts");
  const rules = (await config.headers?.()) ?? [];
  assert.ok(rules.length > 0, "the config's rules were read");
  for (const r of rules) {
    if (!r.headers.some((h) => h.key.toLowerCase() === "cache-control")) continue;
    // Every caching rule names one literal file path (no wildcard, no parameter, never "/").
    assert.match(r.source, /^\/[\w.-]+\.[A-Za-z0-9]+$/, `a Cache-Control rule matches more than one file: ${r.source}`);
  }
});

test("the proxy sets Cache-Control only on its own answers (a redirect, the setup 503, the points icon)", () => {
  const proxy = read("proxy.ts");
  const sets = proxy.match(/Cache-Control/g) ?? [];
  assert.equal(sets.length, 3, "a new Cache-Control in the proxy: check it can never reach /");
  assert.match(proxy, /if \(path === pointsIconPath\(\)\) res\.headers\.set\("Cache-Control", "public, max-age=2592000"\);/);
  assert.match(proxy, /export const config = \{/, "END region read");
});
