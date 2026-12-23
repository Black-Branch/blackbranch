// One journal line per PayPal refusal (task 89): the order and capture routes answer a refusal and
// say so here, in the existing `[paypal]` shape — which check refused, our row's id, PayPal's order
// id, status, issue code and debug id when PayPal answered. Every value is shape-checked (an id, a
// status, an UPPER_CASE code); anything else is written as "?", so no free text, no amount and no
// person's detail can reach the journal through it. Both routes take guests, so a junk request is
// free: each route+check writes at most PAYPAL_LOG_PER_MINUTE lines a minute, and the next line
// after a held window carries `suppressed=N`. A capture PayPal answered with a 2xx gets one line too
// (logPaypalCapture, task 124): the order id, the capture's status and reason.

/** @test-only the window's size, stepped past by paypalTrace.test.ts. */
export const PAYPAL_LOG_PER_MINUTE = 20;
const WINDOW_MS = 60_000;

type Value = string | number | null | undefined;
const SAFE = /^[A-Za-z0-9_-]{1,64}$/;

function show(v: Value): string {
  if (v === null || v === undefined) return "-";
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.trunc(v)) : "?";
  return SAFE.test(v) ? v : "?";
}

/** The line, built from shape-checked values only.
 *  @test-only logPaypalRefusal below is its runtime caller (a same-file call is not counted);
 *  paypalTrace.test.ts pins the line's shape through it. */
export function paypalRefusalLine(route: "order" | "capture", check: string, fields: Record<string, Value>): string {
  const parts = Object.entries(fields).map(([k, v]) => `${k}=${show(v)}`);
  return [`[paypal] ${route} refused: ${show(check)}`, ...parts].join(" ");
}

const windows = new Map<string, { start: number; written: number; held: number }>();

type Io = { write?: (line: string) => void; now?: () => number };

/** Write one refusal line, inside the per-minute budget of its route+check. */
export function logPaypalRefusal(
  route: "order" | "capture",
  check: string,
  fields: Record<string, Value>,
  io: Io = {},
): void {
  budgeted(`${route}:${check}`, () => paypalRefusalLine(route, check, fields), io.write ?? ((s: string) => console.warn(s)), io.now);
}

/** Write one line for a capture PayPal answered with a 2xx (task 124: success logged nothing, so a
 *  capture PayPal held left only "order opened" in the journal) — the same shape-checked values,
 *  inside its own per-minute budget. */
export function logPaypalCapture(fields: Record<string, Value>, io: Io = {}): void {
  const line = () => ["[paypal] capture answered:", ...Object.entries(fields).map(([k, v]) => `${k}=${show(v)}`)].join(" ");
  budgeted("capture:answered", line, io.write ?? ((s: string) => console.info(s)), io.now);
}

function budgeted(key: string, line: () => string, write: (line: string) => void, clock: () => number = Date.now): void {
  const now = clock();
  let w = windows.get(key);
  let held = 0;
  if (!w || now - w.start >= WINDOW_MS) {
    held = w?.held ?? 0;
    w = { start: now, written: 0, held: 0 };
    windows.set(key, w);
  }
  if (w.written >= PAYPAL_LOG_PER_MINUTE) { w.held += 1; return; }
  w.written += 1;
  write(line() + (held > 0 ? ` suppressed=${held}` : ""));
}

/** @test-only each test starts from fresh budgets, as a restarted web does. */
export function _resetPaypalTraceForTests(): void {
  windows.clear();
}
