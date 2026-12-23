// GET /api/stream/status, RUN: the real route, with the status loader and the census stubbed at
// their module seams. The answer tells the browser not to keep it.
//
// Why: a page's FIRST status poll asks the bare URL (no census yet — useStreamStatusPoll), so it is
// the same URL on every page open, and the answer carried no Cache-Control at all. Firefox keeps
// such an answer and, on a history load (a restored or unloaded tab, back/forward), hands it to the
// page's fetch without asking the server. The page's HTML (sent no-store by Next) said live, the
// first poll got the answer from the last open — before the stream, "not live" with the countdown —
// and the page dropped to the Community tab until the next poll, 30 s later, whose URL carries the
// census and so is never found in the cache. Seen on 2026-12-02 and 2026-12-03 (player debug).
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/api/stream/status/noStore.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";

type Status = { live: boolean; community: unknown; communities: unknown[] };
const S: { status: Status; cc: (string | null)[] } = { status: { live: true, community: null, communities: [] }, cc: [] };
(globalThis as unknown as { __statusTest: typeof S }).__statusTest = S;

const STUBS: Record<string, string> = {
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => globalThis.__statusTest.status;`,
  "@/app/lib/sourceCensusStore": `export async function recordAndMaybeFlush() {}`,
  "@/app/lib/captionsWant": `export function noteCaptionLang(l) { globalThis.__statusTest.cc.push(l); }`,
  // The route imports only a type from here; type stripping leaves an empty import behind.
  "next/server": `export {};`,
};
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    return specifier in STUBS ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

// The route reads only `req.url`, which a plain Request carries.
const { GET } = (await import("./route.ts")) as unknown as { GET: (req: Request) => Promise<Response> };
const ask = (url: string) => GET(new Request(url));

test("a live answer reaches the page as given, and the browser may not keep it", async () => {
  S.status = { live: true, community: null, communities: [] };
  const res = await ask("https://site.test/api/stream/status");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), S.status);
  assert.match(res.headers.get("cache-control") ?? "", /\bno-store\b/,
    "the first poll's URL is the same on every open: a kept answer is replayed into a later page");
});

test("the poll's subtitle language is handed to the forwarder (captionsWant.ts), and the answer does not wait on it", async () => {
  S.cc = [];
  await ask("https://site.test/api/stream/status?src=twitch&tab=t1&cc=es");
  await ask("https://site.test/api/stream/status");
  assert.deepEqual(S.cc, ["es", null]);
});

test("a not-live answer is not kept either: an old one would take a live page off live", async () => {
  S.status = { live: false, community: { key: "UCmadeup" }, communities: [{ key: "UCmadeup" }] };
  for (const url of ["https://site.test/api/stream/status", "https://site.test/api/stream/status?src=twitch&tab=t1"]) {
    const res = await ask(url);
    assert.deepEqual(await res.json(), S.status);
    assert.match(res.headers.get("cache-control") ?? "", /\bno-store\b/, url);
  }
});
