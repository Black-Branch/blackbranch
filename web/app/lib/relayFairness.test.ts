// The media relays under a many-address flood, RUN (second seat's fix check of S7): ten normal
// viewers ask for about one GIF a second each while flooding addresses ask for GIFs they never
// finish reading (each holds its slot to the relay's 10 s backstop). Time is scaled 1:25 (400 ms
// stands for 10 s). With the per-address share alone, three addresses held all 12 slots and a freed
// slot went to the OLDEST waiter — the flooders' — so half the viewers' GIFs failed. Now a freed
// slot goes to the waiter whose key holds the FEWEST slots, the waiters have one site-wide ceiling
// (a full one sheds the longest queue first), and IPv6 is one key per /56 for these gates.
// Run: env -u DATABASE_URL node --test app/lib/relayFairness.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { createFairGate } from "./concurrencyGate.ts";
import { GIF_GATE, relayAddressKey } from "./relayGates.ts";
import { PEER_HEADER } from "./rateLimit.ts";

const SCALE = 25;
const HOLD_FLOOD = 10_000 / SCALE;
const HOLD_VIEWER = 200 / SCALE;
const RUN_MS = 3000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Result = { served: number; asked: number; waits: number[]; peakParked: number };

async function run(flooders: string[]): Promise<Result> {
  const gate = createFairGate({ ...GIF_GATE, maxWaitMs: GIF_GATE.maxWaitMs / SCALE });
  const out: Result = { served: 0, asked: 0, waits: [], peakParked: 0 };
  let stop = false;
  const tasks: Promise<void>[] = [];
  // Each flooding address keeps 60 requests in flight, each one re-asked as soon as it ends.
  for (const key of flooders) {
    for (let i = 0; i < 60; i++) {
      tasks.push((async () => {
        while (!stop) {
          const r = await gate.acquire([key]);
          if (r) { await sleep(HOLD_FLOOD); r(); } else await sleep(5);
        }
      })());
    }
  }
  await sleep(20);
  for (let v = 0; v < 10; v++) {
    tasks.push((async () => {
      await sleep(v * 4);
      while (!stop) {
        out.asked++;
        const t0 = Date.now();
        const r = await gate.acquire([`ip:203.0.113.${v + 1}`]);
        if (r) { out.served++; out.waits.push((Date.now() - t0) * SCALE); await sleep(HOLD_VIEWER); r(); }
        await sleep(1000 / SCALE);
      }
    })());
  }
  const sampler = setInterval(() => { out.peakParked = Math.max(out.peakParked, gate.parked()); }, 5);
  await sleep(RUN_MS);
  stop = true;
  clearInterval(sampler);
  await Promise.all(tasks);
  return out;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? Infinity; };
const report = (name: string, r: Result) =>
  console.log(`[relay-fairness] ${name}: ${r.served}/${r.asked} viewer GIFs served (${Math.round((100 * r.served) / r.asked)} %), median wait ${median(r.waits)} ms (at full scale), peak parked ${r.peakParked}`);

for (const [name, flooders] of [
  ["three flooding addresses", ["ip:198.51.100.1", "ip:198.51.100.2", "ip:198.51.100.3"]],
  ["six flooding addresses", Array.from({ length: 6 }, (_, i) => `ip:198.51.100.${10 + i}`)],
] as const) {
  test(`ten viewers are served while ${name} flood the GIF relay`, { timeout: 20_000 }, async () => {
    const r = await run([...flooders]);
    report(name, r);
    assert.ok(r.asked > 200, "the run asked too little to judge");
    assert.ok(r.served / r.asked >= 0.95, `only ${r.served}/${r.asked} viewer GIFs were served`);
    assert.ok(median(r.waits) <= 2000, `viewers waited a median ${median(r.waits)} ms`);
    assert.ok(r.peakParked <= GIF_GATE.maxQueued, `${r.peakParked} requests parked, over the site-wide ceiling`);
  });
}

test("a /56 of IPv6 addresses is one key for the relays — a home line cannot be hundreds of callers", { timeout: 20_000 }, async () => {
  const req = (peer: string) => new Request("https://site.test/x", { headers: { [PEER_HEADER]: peer } });
  const keys = new Set(Array.from({ length: 256 }, (_, i) => relayAddressKey(req(`2001:db8:1:${(0x4200 + i).toString(16)}::1`), {})));
  assert.equal(keys.size, 1, "one /56 became many keys");
  assert.notEqual(relayAddressKey(req("2001:db8:1:4300::1"), {}), [...keys][0], "the next /56 is another caller");
  assert.equal(relayAddressKey(req("198.51.100.7"), {}), "ip:198.51.100.7", "IPv4 stays per address");
  const r = await run([...keys]);
  report("a /56 of flooding addresses", r);
  assert.ok(r.served / r.asked >= 0.95, `only ${r.served}/${r.asked} viewer GIFs were served`);
});
