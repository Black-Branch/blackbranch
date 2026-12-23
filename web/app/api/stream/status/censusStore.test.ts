// GET /api/stream/status, RUN: the real route, the real census store and the real delay census —
// only the status loader and the database pool are stubbed at their module seams. An empty census
// writes no row and leaves the minute unspent. Polls carrying `lag` come out, at the minute's flush,
// as one journal line per source, mode and method; params that no real player sends are dropped;
// nothing per tab reaches the log.
//
// Run: node --test app/api/stream/status/censusStore.test.ts
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const inserts: unknown[][] = [];
(globalThis as unknown as { __delayTest: { inserts: unknown[][] } }).__delayTest = { inserts };

const STUBS: Record<string, string> = {
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ({ live: true, community: null, communities: [] });`,
  "@/lib/db": `export default { query: async (_sql, params) => { globalThis.__delayTest.inserts.push(params); return { rows: [] }; } };`,
  "next/server": `export {};`,
};
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    if (specifier in STUBS) return { url: `stub:${specifier}`, shortCircuit: true };
    // Everything else under the alias is the real module.
    if (specifier.startsWith("@/")) return { url: pathToFileURL(path.join(WEB, `${specifier.slice(2)}.ts`)).href, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

const T0 = Date.UTC(2026, 11, 10, 20, 0, 0);
mock.timers.enable({ apis: ["Date"], now: T0 });
const logged: string[] = [];
mock.method(console, "log", (...a: unknown[]) => { logged.push(a.join(" ")); });

const { GET } = (await import("./route.ts")) as unknown as { GET: (req: Request) => Promise<Response> };
const poll = async (q: string) => {
  const res = await GET(new Request(`https://site.test/api/stream/status?${q}`));
  assert.equal(res.status, 200);
  // The census runs fire-and-forget: let it settle before the next step.
  await new Promise((r) => setImmediate(r));
};
const delayLog = () => logged.filter((l) => l.startsWith("[delay]"));

test("a poll while nobody is counted writes no row and does not use up the minute: the first viewer's row follows at once", async () => {
  // The bare first poll of a page load casts no vote, so the census is empty.
  await poll("");
  assert.equal(inserts.length, 0, "nobody watching: no row");
  // Were the gate consulted before the emptiness check, this row would wait a whole minute.
  await poll("src=native&tab=tabzzzz1");
  assert.equal(inserts.length, 1);
  assert.equal((inserts[0] as number[])[0], 1, "one native viewer");
});

test("a minute of polls becomes one line per source, mode and method, with median, p90 and unknowns", async () => {
  // The delay lines' own minute started with the first poll above, which had nothing to say.
  assert.deepEqual(delayLog(), []);
  mock.timers.tick(60_000);
  await poll("src=native&tab=tabaaaa1&lag=2.0&mode=webrtc&lm=ntp");
  assert.deepEqual(delayLog(), ["[delay] source=native mode=webrtc m=ntp n=1 median=2.0 p90=2.0 unknown=0"]);
  logged.length = 0;

  mock.timers.tick(20_000);
  await poll("src=native&tab=tabaaaa2&lag=3.0&mode=webrtc&lm=ntp");
  await poll("src=native&tab=tabaaaa3&lag=4.0&mode=webrtc&lm=ntp");
  await poll("src=native&tab=tabaaaa4&lag=10.5&mode=webrtc&lm=ntp");
  await poll("src=native&tab=tabaaaa5&lag=unknown&mode=webrtc&lm=ntp");    // Firefox
  await poll("src=native&tab=tabaaaa6&lag=6.5&mode=hls&lm=pdt");
  await poll("src=twitch&tab=tabaaaa7&lag=5.2&lm=api");
  await poll("src=kick&tab=tabaaaa8&lag=unknown&lm=none");
  // Dropped: no real player sends these. The tab is still counted in the census, without a delay.
  await poll("src=native&tab=tabbad01&lag=200&mode=webrtc&lm=ntp");      // past 120 s
  await poll("src=native&tab=tabbad02&lag=-1&mode=webrtc&lm=ntp");       // negative
  await poll("src=native&tab=tabbad03&lag=3.0&mode=webrtc&lm=pdt");      // wrong method for the mode
  await poll("src=youtube&tab=tabbad04&lag=4.0&lm=api");                 // YouTube publishes no figure
  await poll("src=twitch&tab=tabbad05&lag=4.0&mode=webrtc&lm=api");      // a mode on an embed
  await poll("src=native&tab=tabbad06&lag=1e2&mode=webrtc&lm=ntp");      // not a plain decimal
  await poll("src=native&tab=tabbad07&lag=3.0&mode=hls&lm=__proto__");
  assert.deepEqual(delayLog(), [], "nothing is written before the minute is up");

  mock.timers.tick(40_000);
  await poll("src=none&tab=tabaaaa9");
  assert.deepEqual(delayLog(), [
    "[delay] source=kick mode=- m=none n=0 unknown=1",
    // 2.0 (first tab, still fresh), 3.0, 4.0, 10.5 → median 3.5, p90 10.5.
    "[delay] source=native mode=hls m=pdt n=1 median=6.5 p90=6.5 unknown=0",
    "[delay] source=native mode=webrtc m=ntp n=4 median=3.5 p90=10.5 unknown=1",
    "[delay] source=twitch mode=- m=api n=1 median=5.2 p90=5.2 unknown=0",
  ]);
  for (const line of logged) assert.doesNotMatch(line, /tab/, "no tab id reaches the journal");
  // The census row still counts every voter (the dropped-delay tabs included).
  const last = inserts.at(-1) as number[];
  assert.equal(last[0], 11, "native viewers counted, with or without a believable delay");
});

test("a tab that stops sending a delay leaves the lines; one past the census expiry is gone", async () => {
  logged.length = 0;
  mock.timers.tick(30_000);
  // tabaaaa2 keeps watching but its player is not playing now: no lag on its poll.
  await poll("src=native&tab=tabaaaa2");
  mock.timers.tick(31_000);
  await poll("src=native&tab=tabaaaa3&lag=4.4&mode=webrtc&lm=ntp");
  // Everyone else last polled 91 s ago or more: expired.
  assert.deepEqual(delayLog(), ["[delay] source=native mode=webrtc m=ntp n=1 median=4.4 p90=4.4 unknown=0"]);
});

test.after(() => { mock.timers.reset(); mock.restoreAll(); });
