// The tab lock (matrixTabLock.ts) against Node's own Web Locks — the same LockManager API a browser
// gives each tab of one origin. Two "tabs" here are two runs asking for one store's name.
import test from "node:test";
import assert from "node:assert/strict";
import { takeStoreLock } from "./matrixTabLock.ts";

const locks = globalThis.navigator.locks;
let n = 0;
const storeName = () => `mx-rust-@casey:site.test-TABTEST${++n}`;
const tick = () => new Promise((r) => setTimeout(r, 10));

test("the first tab takes the lock at once and never reports waiting", async () => {
  const name = storeName();
  let waiting = 0;
  const lock = await takeStoreLock(name, { stale: () => false, onWaiting: () => waiting++ });
  assert.ok(lock);
  assert.equal(waiting, 0);
  assert.deepEqual((await locks.query()).held?.filter((l) => l.name === name).length, 1);
  lock.release();
});

test("a second tab reports waiting, waits, and gets the lock the moment the first releases it", async () => {
  const name = storeName();
  const first = await takeStoreLock(name, { stale: () => false, onWaiting: () => assert.fail("the first tab must not wait") });
  assert.ok(first);
  let waiting = 0;
  const got: { lock?: Awaited<ReturnType<typeof takeStoreLock>> } = {};
  const p = takeStoreLock(name, { stale: () => false, onWaiting: () => waiting++ }).then((l) => { got.lock = l; });
  await tick();
  assert.equal(waiting, 1, "the waiting tab says so (\"Open in another tab\")");
  assert.ok(!("lock" in got), "and does not start while the other tab holds the store");
  first.release();
  await p;
  const second = got.lock;
  assert.ok(second, "the waiting tab starts once the other tab stops");
  const held = (await locks.query()).held?.filter((l) => l.name === name) ?? [];
  assert.equal(held.length, 1);
  second.release();
});

test("a run that went stale while waiting releases the lock at once when it comes", async () => {
  const name = storeName();
  const first = await takeStoreLock(name, { stale: () => false, onWaiting: () => {} });
  assert.ok(first);
  let isStale = false;
  const p = takeStoreLock(name, { stale: () => isStale, onWaiting: () => {} });
  await tick();
  isStale = true; // a retry or an unmount bumped the run
  first.release();
  assert.equal(await p, null);
  await tick();
  assert.deepEqual((await locks.query()).held?.filter((l) => l.name === name) ?? [], [], "nothing is left holding the store");
  const third = await takeStoreLock(name, { stale: () => false, onWaiting: () => assert.fail("the store is free") });
  assert.ok(third);
  third.release();
});

test("a browser whose Web Locks refuse the request (SecurityError) starts as before, never left waiting", async () => {
  let waiting = 0;
  const refusing = { request: () => Promise.reject(new DOMException("denied", "SecurityError")) } as never;
  const lock = await takeStoreLock(storeName(), { stale: () => false, onWaiting: () => waiting++, locks: refusing });
  assert.ok(lock, "the client starts without a lock");
  assert.equal(waiting, 0);
  lock.release();
  const throwing = { request: () => { throw new DOMException("denied", "SecurityError"); } } as never;
  assert.ok(await takeStoreLock(storeName(), { stale: () => false, onWaiting: () => {}, locks: throwing }));
});

test("a browser without Web Locks starts as before", async () => {
  let waiting = 0;
  const lock = await takeStoreLock(storeName(), { stale: () => false, onWaiting: () => waiting++, locks: null });
  assert.ok(lock);
  assert.equal(waiting, 0);
  lock.release();
});
