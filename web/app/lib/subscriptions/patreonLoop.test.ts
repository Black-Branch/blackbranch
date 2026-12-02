// The Patreon background loop (task 71, reviewer round 1 finding 2; second seat F3): a sweep is done
// only when it FINISHED — a failed one is tried again with a growing wait, never left for tomorrow —
// a restart loses no pending change, and the drain is never held up by the sweep. Fake adapter, fake clock.
import test from "node:test";
import assert from "node:assert/strict";
import { createPatreonLoop } from "./patreon.ts";
import { PatreonRefused, PatreonUnavailable } from "../patreonApi.ts";

const MIN = 60_000;

function harness(o: { configured?: boolean; map?: string } = {}) {
  let clock = Date.parse("2026-11-15T12:00:00Z");
  let map = o.map ?? '{"1001":"supporter"}';
  let configured = o.configured ?? true;
  const sweeps: number[] = [];
  const drains: number[] = [];
  const house: boolean[] = [];
  let sweepFails: (Error | "unfinished")[] = [];
  const adapter = {
    sweep: async () => {
      sweeps.push(clock);
      const f = sweepFails.shift();
      if (f === "unfinished") return { written: 0, failed: 1, refused: 0 };
      if (f) throw f;
      return { written: 1, failed: 0, refused: 0 };
    },
    drain: async () => { drains.push(clock); return { rows: 0, stopped: false }; },
  };
  const lines: string[] = [];
  const make = () => createPatreonLoop({
    adapter: async () => adapter, configured: () => configured, tierMapKey: () => map,
    housekeep: async (c) => { house.push(c); }, now: () => clock,
    log: { log: (...a: unknown[]) => lines.push(a.join(" ")), warn: (...a: unknown[]) => lines.push(a.join(" ")), error: (...a: unknown[]) => lines.push(a.join(" ")) },
  });
  return {
    make, sweeps, drains, house, lines,
    advance: (ms: number) => { clock += ms; },
    setMap: (m: string) => { map = m; },
    setConfigured: (c: boolean) => { configured = c; },
    failNextSweeps: (...f: (Error | "unfinished")[]) => { sweepFails = f; },
  };
}

test("a fresh process sweeps on its first tick — a tier-map change made while it was down is applied (RESTART)", async () => {
  const h = harness();
  const loop = h.make();
  await loop.tick();
  assert.equal(h.sweeps.length, 1);
  h.advance(MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 1, "a finished sweep ran again a minute later");
  // A restart: a new loop, the same (changed) map — it sweeps.
  h.setMap("{}");
  const restarted = h.make();
  await restarted.tick();
  assert.equal(h.sweeps.length, 2);
});

test("the reviewer's sequence: the map changes, the sweep 429s on page 1 — it is tried again within minutes, not tomorrow", async () => {
  const h = harness();
  const loop = h.make();
  await loop.tick();
  h.setMap("{}");
  h.failNextSweeps(new PatreonUnavailable("members answered 429"));
  h.advance(MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 2, "the change did not start a sweep");
  h.advance(MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 2, "retried with no wait at all");
  h.advance(5 * MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 3, "the failed sweep after a map change was not retried");
  h.advance(MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 3, "a finished retry ran again");
});

test("an UNFINISHED sweep (one member could not be read) is a failure too; the waits grow and stop at an hour", async () => {
  const h = harness();
  const loop = h.make();
  h.failNextSweeps("unfinished", new PatreonUnavailable("x"), new PatreonUnavailable("x"), new PatreonUnavailable("x"), new PatreonUnavailable("x"), new PatreonUnavailable("x"));
  await loop.tick();
  const at: number[] = [];
  for (let i = 0; i < 8 * 60; i++) { h.advance(MIN); await loop.tick(); if (h.sweeps.length > at.length + 1) at.push(i); }
  const gaps = h.sweeps.slice(1).map((t, i) => (t - h.sweeps[i]!) / MIN);
  assert.deepEqual(gaps.slice(0, 6), [5, 10, 20, 40, 60, 60]);
});

test("a site-wide refusal (the creator's token) waits an hour, and says so", async () => {
  const h = harness();
  const loop = h.make();
  h.failNextSweeps(new PatreonRefused("creator token renewal", 400, true));
  await loop.tick();
  h.advance(59 * MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 1);
  h.advance(2 * MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 2);
  assert.ok(h.lines.some((l) => /REFUSED/.test(l)));
});

test("the drain runs every tick, whatever the sweep is doing", async () => {
  const h = harness();
  const loop = h.make();
  h.failNextSweeps(new PatreonUnavailable("x"));
  await loop.tick();
  h.advance(MIN);
  await loop.tick();
  assert.equal(h.drains.length, 2);
});

test("linking switched on later: a sweep at once; switched off: nothing is read, and housekeeping is told so (unread rows go)", async () => {
  const h = harness({ configured: false });
  const loop = h.make();
  await loop.tick();
  assert.equal(h.sweeps.length + h.drains.length, 0, "Patreon was asked while linking is not set up");
  assert.deepEqual(h.house, [false]);
  h.advance(10 * MIN);
  h.setConfigured(true);
  await loop.tick();
  assert.equal(h.sweeps.length, 1, "switching linking on did not sweep");
});

test("a day after the last finished sweep, the next one runs", async () => {
  const h = harness();
  const loop = h.make();
  await loop.tick();
  h.advance(24 * 60 * MIN - MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 1);
  h.advance(2 * MIN);
  await loop.tick();
  assert.equal(h.sweeps.length, 2);
});
