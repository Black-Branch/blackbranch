// The Forums tab's live feed. SERVER ONLY.
//
// One watcher for the whole process — never one per viewer: while at least one Forums tab is open
// anywhere, the forum reader long-polls its own /sync (forumReader.changes); a forum room that
// changed has its cached snapshot dropped and every open tab is told "room X changed" over
// GET /api/forum/live (an event stream). Votes and pins, which live in Postgres, say so here too.
// With no tab open nothing runs. A change is said at most once per room per DEBOUNCE_MS, so a
// burst of reactions is one refetch per tab, not one per reaction.
//
// Caps: MAX_PER_KEY streams per address, MAX_TOTAL in all; past them the route refuses and the tab
// keeps its slow poll. Every stream ends the moment the process is asked to stop (shutdownSignal),
// so a restart never waits on an open tab (stopDrain.ts).

export type LiveSink = { send: (roomId: string) => void; close: () => void };
type ChangesFn = (since: string | null, signal: AbortSignal) => Promise<{ next: string; rooms: string[] }>;

const LIVE_LIMITS = { maxPerKey: 4, maxTotal: 1000, debounceMs: 1500, backoffMs: [1000, 2000, 5000, 15_000, 30_000] } as const;

export type ForumLive = {
  /** A new stream: null when its address or the process is at the cap (or stopping). */
  subscribe(key: string, sink: LiveSink): (() => void) | null;
  /** Something about this room changed that /sync cannot see (a vote, a pin). */
  publish(roomId: string): void;
  /** For tests: whether the watcher is long-polling right now, and how many streams are open. */
  state(): { watching: boolean; streams: number };
};

export function createForumLive({ changes, stop, limits = LIVE_LIMITS, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: {
  changes: ChangesFn;
  stop: AbortSignal;
  limits?: { maxPerKey: number; maxTotal: number; debounceMs: number; backoffMs: readonly number[] };
  wait?: (ms: number) => Promise<void>;
}): ForumLive {
  const sinks = new Map<LiveSink, string>();
  const perKey = new Map<string, number>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let loop: AbortController | null = null;

  const emit = (roomId: string) => {
    if (pending.has(roomId)) return;
    pending.set(roomId, setTimeout(() => {
      pending.delete(roomId);
      for (const s of sinks.keys()) {
        try { s.send(roomId); } catch { /* a closed stream is dropped by its own close */ }
      }
    }, limits.debounceMs));
  };

  async function run(ac: AbortController) {
    let since: string | null = null;
    let failures = 0;
    while (!ac.signal.aborted && sinks.size > 0) {
      try {
        const r = await changes(since, ac.signal);
        since = r.next;
        failures = 0;
        for (const id of r.rooms) emit(id);
      } catch {
        if (ac.signal.aborted) break;
        await wait(limits.backoffMs[Math.min(failures, limits.backoffMs.length - 1)] ?? 30_000);
        failures += 1;
      }
    }
    if (loop === ac) loop = null;
  }

  const ensureWatching = () => {
    if (loop || stop.aborted || sinks.size === 0) return;
    const ac = new AbortController();
    loop = ac;
    void run(ac);
  };
  const stopWatching = () => {
    if (sinks.size > 0 || !loop) return;
    loop.abort();
    loop = null;
  };

  stop.addEventListener("abort", () => {
    loop?.abort();
    loop = null;
    for (const s of [...sinks.keys()]) {
      try { s.close(); } catch { /* already closed */ }
    }
    sinks.clear();
    perKey.clear();
  }, { once: true });

  return {
    subscribe(key, sink) {
      if (stop.aborted || sinks.size >= limits.maxTotal || (perKey.get(key) ?? 0) >= limits.maxPerKey) return null;
      sinks.set(sink, key);
      perKey.set(key, (perKey.get(key) ?? 0) + 1);
      ensureWatching();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (!sinks.delete(sink)) return;
        const n = (perKey.get(key) ?? 1) - 1;
        if (n <= 0) perKey.delete(key); else perKey.set(key, n);
        stopWatching();
      };
    },
    publish: emit,
    state: () => ({ watching: loop !== null, streams: sinks.size }),
  };
}
