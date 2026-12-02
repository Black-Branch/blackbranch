// The concurrency gate shared by the media relay and ensureStripeCustomer.
import test from "node:test";
import assert from "node:assert/strict";
import { createConcurrencyGate, createFairGate } from "./concurrencyGate.ts";

test("the gate admits up to its bound, queues the next, and hands a freed slot on", async () => {
  const gate = createConcurrencyGate({ maxConcurrent: 2, maxQueued: 1, maxWaitMs: 1000 });
  const a = await gate.acquire();
  const b = await gate.acquire();
  assert.ok(a && b);
  let cGot = false;
  const c = gate.acquire().then((r) => { cGot = true; return r; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cGot, false, "a third relay waits while two run");
  assert.equal(await gate.acquire(), null, "the queue is full — refuse rather than pile up");
  a!();
  const cr = await c;
  assert.ok(cr, "the freed slot goes to the waiter");
  b!(); cr!();
  assert.ok(await gate.acquire(), "and slots come back");
});

test("a waiter that is not served in time gets null and does not take a slot later", async () => {
  const gate = createConcurrencyGate({ maxConcurrent: 1, maxQueued: 4, maxWaitMs: 30 });
  const a = await gate.acquire();
  assert.equal(await gate.acquire(), null);
  a!();
  const again = await gate.acquire();
  assert.ok(again, "the timed-out waiter must not have consumed the slot");
});

// ── The fair gate: no caller takes the site's slots from the others (security read S7) ────────
// The media relays had ONE gate for the whole site, so one caller holding every slot (or the
// whole queue) switched pictures and GIFs off for everyone. A key holds at most its share; a
// freed slot goes to the waiter whose keys hold the fewest; waiting is bounded per key and
// site-wide. The many-address flood is run in relayFairness.test.ts.

const tick = () => new Promise((r) => setTimeout(r, 5));
const opts = (o: { max: number; queued: number; keyMax: number; keyQueued: number; reserve?: number }) =>
  ({ maxConcurrent: o.max, maxQueued: o.queued, maxWaitMs: 1000, perKey: { maxConcurrent: o.keyMax, maxQueued: o.keyQueued }, reserveForNew: o.reserve ?? 0 });

test("fair gate: one key holds at most its share; another key still gets a slot at once", async () => {
  const gate = createFairGate(opts({ max: 3, queued: 60, keyMax: 1, keyQueued: 50 }));
  const held = await gate.acquire(["ip:a"]);
  assert.ok(held);
  const waiting = Array.from({ length: 50 }, () => gate.acquire(["ip:a"]));
  await tick();
  const other = await gate.acquire(["ip:b"]);
  assert.ok(other, "a second caller waited behind the first caller's flood");
  other!();
  held!();
  for (const w of waiting) { const r = await w; assert.ok(r); r!(); }
});

test("fair gate: a freed slot goes to the waiter whose key holds the fewest — not the oldest", async () => {
  const gate = createFairGate(opts({ max: 3, queued: 60, keyMax: 3, keyQueued: 50 }));
  const a1 = await gate.acquire(["ip:a"]);
  const a2 = await gate.acquire(["ip:a"]);
  const x1 = await gate.acquire(["ip:x"]);
  assert.ok(a1 && a2 && x1);
  // ip:a (holding 2) asks first; then ip:c (holding none). x frees its slot — c gets it.
  let aGot = false, cGot = false;
  const aNext = gate.acquire(["ip:a"]).then((r) => { aGot = true; return r; });
  const cNext = gate.acquire(["ip:c"]).then((r) => { cGot = true; return r; });
  await tick();
  x1!();
  await tick();
  assert.equal(cGot, true, "the key holding none waited behind an older waiter whose key held two");
  assert.equal(aGot, false);
  (await cNext)!();
  await tick();
  assert.equal(aGot, true, "ip:a is served at the next free slot");
  (await aNext)!(); a1!(); a2!();
});

test("fair gate: a key whose own queue is full is refused, and the refusal costs nobody else", async () => {
  const gate = createFairGate(opts({ max: 4, queued: 10, keyMax: 1, keyQueued: 1 }));
  const a = await gate.acquire(["ip:a"]);
  const queued = gate.acquire(["ip:a"]);
  assert.equal(await gate.acquire(["ip:a"]), null, "the caller's own queue is full");
  const b = await gate.acquire(["ip:b"]);
  assert.ok(b, "another caller is untouched");
  a!(); b!();
  const q = await queued; assert.ok(q); q!();
});

test("fair gate: every key must admit — an account cap and an address cap both hold", async () => {
  const gate = createFairGate(opts({ max: 10, queued: 10, keyMax: 2, keyQueued: 0 }));
  const r1 = await gate.acquire(["acct:x", "ip:1"]);
  const r2 = await gate.acquire(["acct:x", "ip:2"]);
  assert.ok(r1 && r2);
  assert.equal(await gate.acquire(["acct:x", "ip:3"]), null, "a third address lifted the account's cap");
  const s1 = await gate.acquire(["acct:y", "ip:9"]);
  const s2 = await gate.acquire(["acct:z", "ip:9"]);
  assert.ok(s1 && s2);
  assert.equal(await gate.acquire(["acct:w", "ip:9"]), null, "a third account lifted the address's cap");
  const w1 = await gate.acquire(["acct:w", "ip:10"]);
  const w2 = await gate.acquire(["acct:w", "ip:11"]);
  assert.ok(w1 && w2, "the refused attempt kept one of acct:w's slots");
  r1!(); r2!(); s1!(); s2!(); w1!(); w2!();
});

test("fair gate: the site-wide queue is bounded; full, it sheds the longest key's newest waiter for a newcomer", async () => {
  const gate = createFairGate(opts({ max: 1, queued: 5, keyMax: 1, keyQueued: 50 }));
  const run = await gate.acquire(["ip:x"]);
  const flood = Array.from({ length: 5 }, () => gate.acquire(["ip:a"]));
  await tick();
  assert.equal(gate.parked(), 5);
  const viewer = gate.acquire(["ip:v"]);
  await tick();
  assert.equal(gate.parked(), 5, "the site-wide queue grew past its ceiling");
  assert.equal(await flood[4], null, "the flood's newest waiter was not the one shed");
  // The longest key itself is refused when the queue is full: it never sheds its own or a lighter key's.
  assert.equal(await gate.acquire(["ip:a"]), null, "the flooding key grew the full queue");
  assert.equal(gate.parked(), 5);
  // Served in turn as slots free (ties go to the oldest): the shed-in viewer is among them.
  run!();
  for (const w of flood.slice(0, 4)) { const r = await w; assert.ok(r); r!(); }
  const v = await viewer;
  assert.ok(v, "the shed-in viewer was never served");
  v!();
});

test("fair gate: the reserved slots go only to callers holding none, so holders cannot fill the site", async () => {
  const gate = createFairGate(opts({ max: 6, queued: 60, keyMax: 4, keyQueued: 50, reserve: 2 }));
  // Two callers that hold on: each takes slots until only the reserve is left.
  const holds = [];
  for (const k of ["ip:a", "ip:a", "ip:a", "ip:b"]) holds.push(await gate.acquire([k]));
  assert.ok(holds.every(Boolean));
  let more = false;
  const extra = gate.acquire(["ip:b"]).then((r) => { more = true; return r; });
  await tick();
  assert.equal(more, false, "a caller already holding a slot took a reserved one");
  // Two newcomers are served at once from the reserve.
  const n1 = await gate.acquire(["ip:n1"]);
  const n2 = await gate.acquire(["ip:n2"]);
  assert.ok(n1 && n2, "a newcomer waited although the reserve was free");
  n1!(); n2!();
  for (const h of holds) h!();
  (await extra)!();
});

test("fair gate: a release is idempotent and an idle key is forgotten (no map growth)", async () => {
  const gate = createFairGate(opts({ max: 2, queued: 0, keyMax: 1, keyQueued: 0 }));
  for (let i = 0; i < 100; i++) { const r = await gate.acquire([`ip:${i}`]); assert.ok(r); r!(); r!(); }
  assert.equal(gate.keysHeld(), 0, "keys that hold nothing must not stay in memory");
  const a = await gate.acquire(["ip:a"]);
  a!(); a!();
  const b = await gate.acquire(["ip:b"]);
  const c = await gate.acquire(["ip:c"]);
  assert.ok(b && c, "a double release lost a slot");
  assert.equal(await gate.acquire(["ip:d"]), null, "a double release freed a second shared slot");
  b!(); c!();
  assert.equal(gate.keysHeld(), 0);
});

test("fair gate: a waiter that is not served in time gets null and leaves no trace", async () => {
  const gate = createFairGate({ maxConcurrent: 1, maxQueued: 5, maxWaitMs: 30, perKey: { maxConcurrent: 1, maxQueued: 5 }, reserveForNew: 0 });
  const a = await gate.acquire(["ip:a"]);
  assert.equal(await gate.acquire(["ip:b"]), null);
  assert.equal(gate.parked(), 0);
  a!();
  assert.equal(gate.keysHeld(), 0);
});
