// One view read again and again (the Admin Panel's "Can't change yet" re-read, task 101): the newest
// read's answer wins — a slower, earlier answer that arrives after it is dropped — and a periodic
// re-read starts none while one is in flight. Pure, so a test drives it.
export function createLatestRead() {
  let seq = 0;
  let inFlight = 0;
  return {
    /** A read starts: its token, to ask `isLatest` with when it answers. */
    start(): number { inFlight += 1; return ++seq; },
    /** The read with this token answered (or failed). */
    done(): void { inFlight = Math.max(0, inFlight - 1); },
    /** This read is the newest one started: its answer may be shown. */
    isLatest(token: number): boolean { return token === seq; },
    /** Some read is still out (a periodic re-read waits). */
    busy(): boolean { return inFlight > 0; },
  };
}
