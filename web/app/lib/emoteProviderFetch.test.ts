// The emote list's provider fetch has a deadline of its own. Run with:
//   node --test app/lib/emoteProviderFetch.test.ts
//
// Seen 2026-11-19 at a deploy: FrankerFaceZ's API accepted the connection and never answered. The
// cold emote list (the first request after every web restart) waited on it with no timeout but the
// runtime's own five minutes, so /api/emotes hung and every emote on the site showed as text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { emoteProviderFetch } from "./emoteProviderFetch.ts";

/** A stand-in provider; it is closed on every path, so a failing step cannot hang the file. */
async function withProvider(handler: Parameters<typeof createServer>[1], run: (url: string) => Promise<void>): Promise<void> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** `p`, or a plain failure after `ms`: without the deadline under test these waits would never end. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: still waiting after ${ms} ms`)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

test("a provider that accepts the connection and never answers is given up on at the deadline", async () => {
  await withProvider(() => { /* never answers */ }, async (url) => {
    const started = Date.now();
    await assert.rejects(within(emoteProviderFetch(url, {}, 200), 3_000, "the fetch"), (err: Error) => err.name === "TimeoutError");
    assert.ok(Date.now() - started < 3_000, "the wait ended at the deadline, not at the runtime's own");
  });
});

test("a provider that sends headers and then stalls the body is given up on too", async () => {
  await withProvider((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.write("{\"sets\":"); }, async (url) => {
    const res = await emoteProviderFetch(url, {}, 300);
    assert.equal(res.status, 200);
    await assert.rejects(within(res.json(), 3_000, "the body"), (err: Error) => err.name === "TimeoutError");
  });
});

test("a provider that answers in time passes through, with the caller's headers", async () => {
  let seen = "";
  await withProvider((req, res) => { seen = String(req.headers["client-id"]); res.writeHead(200, { "content-type": "application/json" }); res.end("{\"ok\":true}"); }, async (url) => {
    const res = await emoteProviderFetch(url, { headers: { "Client-Id": "abc" } }, 5_000);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(seen, "abc");
  });
});

test("the default deadline is one a cold page can wait out, and far under the runtime's five minutes", async () => {
  let signal: AbortSignal | null | undefined;
  const f = (async (_url: string | URL | Request, init?: RequestInit) => { signal = init?.signal; return new Response("{}"); }) as typeof fetch;
  await emoteProviderFetch("http://provider.invalid/", {}, undefined, f);
  assert.ok(signal instanceof AbortSignal && !signal.aborted, "every fetch carries a deadline signal");
  const src = readFileSync(new URL("./emoteProviderFetch.ts", import.meta.url), "utf8");
  const ms = Number(/const PROVIDER_TIMEOUT_MS = ([\d_]+);/.exec(src)?.[1]?.replaceAll("_", ""));
  assert.ok(ms >= 3_000 && ms <= 15_000, `the default is ${ms} ms`);
});

test("every provider fetch of the emote list goes through the deadline", () => {
  const src = readFileSync(new URL("../api/emotes/route.ts", import.meta.url), "utf8");
  assert.ok(src.includes('import { emoteProviderFetch } from "@/app/lib/emoteProviderFetch";'), "the route imports the helper");
  // A bare fetch( is one with no deadline: `p.fetch()` (the provider table's own field) is not one.
  assert.deepEqual(src.match(/(?<![\w.])fetch\(/g) ?? [], [], "no bare fetch( is left in the route");
  assert.equal((src.match(/await emoteProviderFetch\(/g) ?? []).length, 7, "the seven provider fetches (Twitch, BTTV ×2, FFZ ×2, 7TV ×2)");
});
