// One crypto engine per stored account, across the tabs of one browser.
//
// Every tab that opens the community, a conversation or Devices & Security starts its own Matrix
// client on the same device id and the same stored account (`mx-rust-{user}-{device}`). Two engines
// on one store hand out the same one-time-key ids with different keys: the server keeps the first
// and refuses the other for ever, and the store that wins the last write is left behind the server.
//
// So a run takes an exclusive Web Lock named for the store before it makes its engine, and holds it
// until its client is stopped; the browser releases a closed tab's lock by itself, so there is no
// handover to get wrong. A tab that finds the lock taken says so and waits for it. A browser without
// Web Locks starts as before.

/** A held lock. `release` is idempotent. */
export type StoreLock = { release: () => void };

type Locks = Pick<LockManager, "request">;

const NO_LOCK: StoreLock = { release: () => {} };

/** Ask for the lock; resolves with a handle once granted, or null when `ifAvailable` found it taken. */
function hold(locks: Locks, name: string, ifAvailable: boolean): Promise<StoreLock | null> {
  return new Promise((resolve, reject) => {
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    locks.request(name, { mode: "exclusive", ifAvailable }, (lock) => {
      if (!lock) { resolve(null); return; }
      resolve({ release: () => release() });
      return held;
    }).catch(reject);
  });
}

/**
 * Take the store's lock for this run. `onWaiting` is called once when another holder has it, before
 * waiting. Resolves with the held lock; with null when the run went stale meanwhile (a lock that came
 * to a stale run is released at once). No Web Locks → a handle that holds nothing.
 */
export async function takeStoreLock(name: string, opts: {
  stale: () => boolean;
  onWaiting: () => void;
  locks?: Locks | null;
}): Promise<StoreLock | null> {
  const locks = opts.locks === undefined ? (globalThis.navigator?.locks ?? null) : opts.locks;
  if (!locks) return opts.stale() ? null : NO_LOCK;
  let lock: StoreLock | null;
  try {
    lock = await hold(locks, name, true);
    if (!lock) {
      if (opts.stale()) return null;
      opts.onWaiting();
      lock = await hold(locks, name, false);
    }
  } catch {
    // The browser refused the request itself (a SecurityError in some private modes): start as
    // without Web Locks rather than leave the boot waiting on nothing.
    lock = NO_LOCK;
  }
  if (opts.stale()) { lock?.release(); return null; }
  return lock;
}
