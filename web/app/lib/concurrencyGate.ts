// A concurrency bound with a short queue, shared by the server paths that must
// not let a slow dependency pile requests up: the Matrix media relay, and the
// billing paths that hold a database connection across Stripe calls
// (billingConnections.ts).

export type Release = () => void;

/** `acquire()` resolves to a release function, or to null when the queue is
 *  full or the wait ran out. The caller answers 503 then, rather than piling
 *  requests up behind slow work. A release is idempotent; a freed slot goes
 *  straight to the oldest waiter. */
export function createConcurrencyGate(opts: { maxConcurrent: number; maxQueued: number; maxWaitMs: number }) {
  let active = 0;
  const waiting: Array<(r: Release | null) => void> = [];

  function slot(): Release {
    active++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      active--;
      const next = waiting.shift();
      if (next) next(slot());
    };
  }

  function acquire(): Promise<Release | null> {
    if (active < opts.maxConcurrent) return Promise.resolve(slot());
    if (waiting.length >= opts.maxQueued) return Promise.resolve(null);
    return new Promise((resolve) => {
      const serve = (r: Release | null) => { clearTimeout(timer); resolve(r); };
      const timer = setTimeout(() => {
        const i = waiting.indexOf(serve);
        if (i >= 0) waiting.splice(i, 1);
        resolve(null);
      }, opts.maxWaitMs);
      waiting.push(serve);
    });
  }

  return { acquire };
}

export type FairGateOpts = {
  /** Slots for the whole site. */
  maxConcurrent: number;
  /** Requests that may wait, for the whole site. A full queue sheds the longest key's newest
   *  waiter for a caller with fewer waiting, else refuses the newcomer. */
  maxQueued: number;
  maxWaitMs: number;
  /** One key's share: the slots it may hold and the requests it may have waiting. */
  perKey: { maxConcurrent: number; maxQueued: number };
  /** Slots only a key holding none may take: a caller already holding one gets a second only
   *  while more than this many are free — so callers that hold on (a reader that never reads)
   *  can never fill the last ones, and a newcomer is served at once. */
  reserveForNew: number;
};

/** A gate shared by many callers (each request names its KEYS — an address, an account; prefix
 *  them, "ip:…" / "acct:…"), so no caller can take the site's slots from the others:
 *  - a request runs only while every one of its keys holds fewer than `perKey.maxConcurrent`, and
 *    a key already holding a slot never takes the last `reserveForNew`;
 *  - a freed slot goes to the waiter whose keys hold the FEWEST slots (ties: the oldest), so a
 *    flooding key that re-asks at once never crowds out a key holding none;
 *  - waiting is bounded per key and site-wide; when the site-wide queue is full, the key with the
 *    most waiters gives up its newest one to a caller with fewer (else the newcomer is refused).
 *  `acquire` resolves to a release (idempotent) or null — the caller answers 503 then. */
export function createFairGate(opts: FairGateOpts) {
  type Waiter = { keys: string[]; serve: (r: Release | null) => void };
  let active = 0;
  const held = new Map<string, number>();
  const queued = new Map<string, number>();
  const waiting: Waiter[] = [];
  const count = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const bump = (m: Map<string, number>, k: string, d: number) => {
    const n = count(m, k) + d;
    if (n <= 0) m.delete(k); else m.set(k, n);
  };
  const canRun = (keys: string[]) =>
    active < opts.maxConcurrent
    && keys.every((k) => count(held, k) < opts.perKey.maxConcurrent)
    && (keys.every((k) => count(held, k) === 0) || active < opts.maxConcurrent - opts.reserveForNew);
  const load = (w: Waiter) => Math.max(0, ...w.keys.map((k) => count(held, k)));

  function grant(keys: string[]): Release {
    active++;
    for (const k of keys) bump(held, k, 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      active--;
      for (const k of keys) bump(held, k, -1);
      dispatch();
    };
  }

  function unqueue(w: Waiter) {
    const i = waiting.indexOf(w);
    if (i < 0) return false;
    waiting.splice(i, 1);
    for (const k of w.keys) bump(queued, k, -1);
    return true;
  }

  function dispatch() {
    while (active < opts.maxConcurrent) {
      let best: Waiter | null = null;
      for (const w of waiting) if (canRun(w.keys) && (!best || load(w) < load(best))) best = w;
      if (!best) return;
      unqueue(best);
      best.serve(grant(best.keys));
    }
  }

  /** Make room in a full queue for `keys`: the longest-queued key's newest waiter is refused, when
   *  that key has more waiting than any of `keys` would. */
  function shedFor(keys: string[]): boolean {
    let top: string | null = null;
    for (const [k, n] of queued) if (!top || n > count(queued, top)) top = k;
    const mine = Math.max(0, ...keys.map((k) => count(queued, k)));
    if (!top || count(queued, top) <= mine + 1) return false;
    for (let i = waiting.length - 1; i >= 0; i--) {
      const w = waiting[i]!;
      if (w.keys.includes(top)) { unqueue(w); w.serve(null); return true; }
    }
    return false;
  }

  function acquire(keyList: readonly string[]): Promise<Release | null> {
    const keys = [...new Set(keyList)];
    if (canRun(keys)) return Promise.resolve(grant(keys));
    if (keys.some((k) => count(queued, k) >= opts.perKey.maxQueued)) return Promise.resolve(null);
    if (waiting.length >= opts.maxQueued && !shedFor(keys)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (unqueue(w)) resolve(null); }, opts.maxWaitMs);
      const w: Waiter = { keys, serve: (r) => { clearTimeout(timer); resolve(r); } };
      waiting.push(w);
      for (const k of keys) bump(queued, k, 1);
    });
  }

  return {
    acquire,
    /** Keys with a slot or a waiter — none may linger once idle. */
    keysHeld: () => new Set([...held.keys(), ...queued.keys()]).size,
    /** Requests waiting, site-wide. */
    parked: () => waiting.length,
  };
}
