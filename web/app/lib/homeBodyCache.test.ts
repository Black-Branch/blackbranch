// Home's shared body and the install's choices are cached apart (task 102, second review, finding
// 4): a failed forum or feed read must never make the whole body uncacheable — the body (stream
// status, last stream, RSS, VODs, boards) is built once a minute whatever the choices do, and only
// the choices are tried again, after a short wait. Run with fake loaders and a fake clock.
// Run: node --test app/lib/homeBodyCache.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeBodyCache } from "./homeBodyCache.ts";

function rig(choicesFail: { now: boolean }) {
  const count = { body: 0, choices: 0 };
  let t = 0;
  const cache = homeBodyCache({
    body: async () => { count.body++; return { data: { built: count.body }, cacheable: true }; },
    choices: async () => { count.choices++; if (choicesFail.now) throw new Error("forum reader down"); return { forums: ["f"] }; },
    none: { forums: [] as string[] },
    now: () => t,
  });
  return { cache, count, at: (ms: number) => { t = ms; } };
}

test("a failing forum / feed read: N requests within a minute build the body ONCE; the choices are tried again only after the short wait; each answer says the choices failed", async () => {
  const fail = { now: true };
  const r = rig(fail);
  for (let i = 0; i < 20; i++) {
    r.at(i * 400); // 20 requests over 8 s
    const a = await r.cache.get();
    assert.deepEqual(a.choices, { forums: [] }, "no choices this once");
    assert.equal(a.choicesOk, false);
  }
  assert.equal(r.count.body, 1, "the body: built once");
  assert.equal(r.count.choices, 1, "the choices: not retried within the short wait (10 s)");
  r.at(10_500);
  await r.cache.get();
  assert.equal(r.count.choices, 2, "after the wait: tried again");
  fail.now = false;
  r.at(21_000);
  const ok = await r.cache.get();
  assert.deepEqual(ok.choices, { forums: ["f"] });
  assert.equal(ok.choicesOk, true);
  assert.equal(r.count.body, 1, "still the one body");
  r.at(50_000);
  await r.cache.get();
  assert.equal(r.count.choices, 3, "a good answer is kept a minute");
  r.at(61_000);
  await r.cache.get();
  assert.equal(r.count.body, 2, "the body's own minute is over: built again");
});

test("restart and retry: a fresh cache asks both once; the same request twice at once is one build of each (single flight)", async () => {
  const r = rig({ now: false });
  await Promise.all([r.cache.get(), r.cache.get()]);
  assert.deepEqual(r.count, { body: 1, choices: 1 });
  const again = rig({ now: false });
  await again.cache.get();
  assert.deepEqual(again.count, { body: 1, choices: 1 });
});
