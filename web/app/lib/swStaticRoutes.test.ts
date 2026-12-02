// Task 65 follow-up 2: on a phone's FIRST reload after a fresh visit the live chat jumped ~0.2
// layout shift on prod, never on later reloads. Measured: with the service worker blocked it never
// happened; with it, the page's own fonts finished 15–30 ms AFTER the first paint (they swap in and
// re-wrap every row), because each request in the worker's scope waits for the worker's fetch event
// — and on that reload the worker is busy with the emote warmer's ~100 picture requests. The page's
// build files (fonts, CSS, scripts under /_next/static/) now skip the worker entirely through the
// Service Worker Static Routing API, registered at install. Runs the REAL public/sw.js in a vm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

class FakeURLPattern { init: Record<string, string>; constructor(init: Record<string, string>) { this.init = init; } }

function install({ routing, urlPattern = true }: { routing: boolean; urlPattern?: boolean }) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const ctx: Record<string, unknown> = {
    self: { addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} }, location: { origin: "https://site.example" } },
    caches: { open: async () => ({ addAll: async () => {}, match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => false }), keys: async () => [], delete: async () => false, match: async () => undefined },
    fetch: async () => new Response(""), Response, URL, Promise, Map, Set, JSON, Object, Array, Math, Date, setTimeout,
  };
  if (urlPattern) ctx.URLPattern = FakeURLPattern;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const routes: unknown[] = [];
  const waits: Promise<unknown>[] = [];
  const event: Record<string, unknown> = { waitUntil: (p: Promise<unknown>) => { waits.push(p); } };
  if (routing) event.addRoutes = async (r: unknown) => { routes.push(...(Array.isArray(r) ? r : [r])); };
  listeners.install!(event);
  return { routes, settled: Promise.allSettled(waits) };
}

test("install routes the page's build files (/_next/static/*) straight to the network, never through the worker", async () => {
  const { routes, settled } = install({ routing: true });
  await settled;
  assert.equal(routes.length, 1);
  const r = routes[0] as { condition: { urlPattern: FakeURLPattern; requestMethod?: string }; source: string };
  assert.equal(r.source, "network");
  assert.ok(r.condition.urlPattern instanceof FakeURLPattern, "a URLPattern, the form every routing-API browser takes");
  assert.equal(JSON.stringify(r.condition.urlPattern.init), JSON.stringify({ pathname: "/_next/static/*" }));
});

test("a browser without the routing API (or URLPattern) installs exactly as before", async () => {
  for (const o of [{ routing: false }, { routing: true, urlPattern: false }]) {
    const { routes, settled } = install(o);
    const out = await settled;
    assert.equal(routes.length, 0, JSON.stringify(o));
    assert.ok(out.every((x) => x.status === "fulfilled"), "install never fails over it");
  }
});

test("retry: a routing API that refuses the rule does not fail the install (the worker still caches pictures)", async () => {
  const listeners: Record<string, (e: unknown) => void> = {};
  const ctx = {
    self: { addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: async () => {} }, location: { origin: "https://site.example" } },
    caches: { open: async () => ({ addAll: async () => {} }) }, URLPattern: FakeURLPattern, Response, URL, Promise, Map, Set, JSON, Object, Array, Math, Date, setTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const waits: Promise<unknown>[] = [];
  listeners.install!({ waitUntil: (p: Promise<unknown>) => waits.push(p), addRoutes: async () => { throw new TypeError("bad rule"); } });
  const out = await Promise.allSettled(waits);
  assert.ok(out.every((x) => x.status === "fulfilled"), "the install promise resolves");
});
