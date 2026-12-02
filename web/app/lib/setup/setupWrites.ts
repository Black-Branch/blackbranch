// What a setup list page saves (task 101, second review item 4): only what the person changed.
// The page is pre-filled with what each value resolves to now — the server's environment included —
// so re-saving an unchanged value would ask the writer to store a value the environment sets, which
// it refuses (serverLock.ts), and the page could never be passed on an install whose env file sets
// one of its fields. The modules step already writes only what differs; a list page now does too.
// A value the server sets is shown locked on the page and is never sent; if one arrives changed,
// the writer refuses it with words. Pure, so a test reads it.

/** How a page shows a resolved value: a string as itself, a switch as "true"/"false", else empty. */
export function shownValue(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "boolean" ? String(v) : "";
}

/** The values to write: each one that differs from what the page was shown, trimmed (empty = clear).
 *  A blank secret keeps what is stored (a secret is never shown, so blank is "unchanged"). */
export function listPageWrites(
  values: Readonly<Record<string, string>>,
  current: (key: string) => string,
  secret: (key: string) => boolean,
): { key: string; value: string | null }[] {
  const out: { key: string; value: string | null }[] = [];
  for (const [key, raw] of Object.entries(values)) {
    const value = raw.trim();
    if (secret(key) ? !value : value === current(key).trim()) continue;
    out.push({ key, value: value || null });
  }
  return out;
}

/** stream-api's grace-window refusal, word for word (instance-config.js UNASKED_ERROR): written for a
 *  person, so said as it is (used just below).
 *  @test-only exported so setupWrites.test.ts pins it to stream-api's own words. */
export const UNASKED_WORDS = "Could not check this setting on every service. Try again in a moment.";
/** web's own "stream-api did not answer" (instanceAdminServer.ts forward). */
const UNREACHABLE_WORDS = "Couldn't reach the server. Try again.";
/** What a setup page says for anything not written for a person (fourth review, item 5; used just below).
 *  @test-only exported so setupWrites.test.ts checks a caught error becomes exactly this. */
export const SAVE_FALLBACK = "This step couldn't be saved. Try again.";

/** A writer's refusal as the setup page says it: never raw JSON and never text written for a
 *  developer (an environment variable's name, a service's journal hint), whatever the status.
 *   409 locked        → "<label> is set on the server and was not changed."
 *   503 the grace one → its own sentence
 *   400 a value's own problem, 502 the server not answering → "<label>: <words>"
 *   anything else     → "<label> could not be saved. Try again."
 *  Words that look like data (braces) are never shown. */
export function saveRefusalWords(label: string, r: { status: number; body: unknown }): string {
  const b = r.body && typeof r.body === "object" ? (r.body as { error?: unknown; locked?: unknown }) : null;
  const words = typeof b?.error === "string" && b.error.trim() && !/[{}]/.test(b.error) ? b.error.trim() : null;
  if (r.status === 409 && b?.locked === true) return `${label} is set on the server and was not changed.`;
  if (r.status === 503 && words === UNASKED_WORDS) return words;
  if (words && (r.status === 400 || (r.status === 502 && words === UNREACHABLE_WORDS))) return `${label}: ${words}`;
  return `${label} could not be saved. Try again.`;
}

/** A sentence written for a person (a refusal said by saveRefusalWords): the setup routes show it. */
export class SaidError extends Error {}

/** What a setup route says for a caught error: a SaidError's sentence, else the plain fallback —
 *  the real error goes to `log` (the server's journal), never to the page. */
export function caughtWords(e: unknown, log: (line: string) => void = (line) => console.error("[setup]", line)): string {
  if (e instanceof SaidError) return e.message;
  log(logLine(e));
  return SAVE_FALLBACK;
}

/** What the journal gets for a caught error: its name and message only (never the object: a driver's
 *  error can carry its whole configuration), with the user part of any URL in it removed.
 *  @test-only exported so setupWrites.test.ts checks a password in a URL never reaches the line. */
export function logLine(e: unknown): string {
  const name = e instanceof Error ? e.name : typeof e;
  const message = e instanceof Error ? e.message : String(e);
  return `${name}: ${message}`.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1").slice(0, 500);
}

/** A setup step's commit (fourth review, item 6): the page's writes first, then what follows them
 *  (the platform ids found from a channel), then the step is RECORDED. A refused write throws before
 *  anything is recorded, so a refused save never marks the step done, and the same Continue goes
 *  through once the save is allowed. */
export async function writeThenRecord(
  writes: readonly { key: string; value: string | null }[],
  write: (key: string, value: string | null) => Promise<void>,
  afterWrites: () => Promise<void>,
  record: () => Promise<void>,
): Promise<void> {
  for (const w of writes) await write(w.key, w.value);
  // Always, also with nothing changed: a lookup that failed last time is tried again by the same Continue
  // (the caller builds afterWrites only when the page holds a key an id is found from).
  await afterWrites();
  await record();
}
