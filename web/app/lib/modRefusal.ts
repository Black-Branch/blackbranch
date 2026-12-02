// One server log line for every moderation attempt that was refused or did not take effect, so the
// next "it didn't work" can be read back: when (the journal's own time), which action, which route,
// why, and who — the moderator and the target as their ids, never a display name, never a message's
// text, never what was typed.
//
//   [mod-refused] action=ban route=/api/mod/ban by=@mod:server target=@someone:server status=403 why=ceiling
//
// Relative imports only: node --test loads this with no "@/" alias.

export type ModRefusal = {
  action: string;
  route: string;
  by: string | null;
  target: string | null;
  status: number;
  /** A short code: not_a_mod · bad_request · no_target · no_match · several_match · near_id · older_only · not_an_account ·
   *  gone (a pressed choice whose accounts no longer exist) · ceiling · placed_above · unavailable · kept_permanent · kept_longer. */
  why: string;
};

/** An id is logged as given only when it looks like one (a Matrix id or a canonical): anything else
 *  a person could have typed is left out. */
function idOrDash(v: string | null): string {
  if (!v) return "-";
  return /^@[^\s:]{1,255}:[^\s]{1,255}$/.test(v) || /^[0-9a-f]{12}$/i.test(v) ? v : "-";
}

// A request from someone signed out or not a moderator is junk a flood can repeat thousands of times:
// the first in a minute writes its line, the rest of that minute are COUNTED, and the count is one
// line per route and reason when the minute ends (flushRefusalCounts). The count still names each
// different account that tried in that minute (the first COUNTED_IDS of them, then how many more),
// so a second person is never hidden behind the first. Every refusal of a moderator's own press is
// still a line each.
const COUNTED = new Set(["not_signed_in", "not_a_mod"]);
const COUNT_WINDOW_MS = 60_000;
/** The most account ids one count line names. */
const COUNTED_IDS = 10;
/** How many more different ids one minute keeps apart to count them (a flood of made-up ids stops
 *  growing it; past it they are still counted in `count`). */
const EXTRA_IDS_HELD = 10_000;
type Count = { n: number; first: string; ids: string[]; extra: Set<string> };
let counting: Map<string, Count> | null = null;

/** Write the minute's counts and start a new minute. @test-only also run by the minute's timer. */
export function flushRefusalCounts(warn: (line: string) => void = console.warn): void {
  const counts = counting;
  counting = null;
  for (const [key, c] of counts ?? []) {
    if (c.n === 0) continue;
    const ids = c.ids.length ? ` by=${c.ids.join(",")}` : "";
    const more = c.extra.size > 0 ? ` more_ids=${c.extra.size}${c.extra.size >= EXTRA_IDS_HELD ? "+" : ""}` : "";
    warn(`[mod-refused] ${key} count=${c.n} window=60s${ids}${more}`);
  }
}

export function logModRefusal(e: ModRefusal, warn: (line: string) => void = console.warn): void {
  const by = idOrDash(e.by);
  if (COUNTED.has(e.why)) {
    const key = `route=${e.route} why=${e.why}`;
    const c = counting?.get(key);
    if (c) {
      c.n++;
      if (by !== "-" && by !== c.first && !c.ids.includes(by)) {
        if (c.ids.length < COUNTED_IDS) c.ids.push(by);
        else if (c.extra.size < EXTRA_IDS_HELD) c.extra.add(by);
      }
      return;
    }
    if (!counting) {
      counting = new Map();
      const t = setTimeout(() => flushRefusalCounts(), COUNT_WINDOW_MS);
      (t as { unref?: () => void }).unref?.();
    }
    counting.set(key, { n: 0, first: by, ids: [], extra: new Set() });
  }
  warn(`[mod-refused] action=${e.action} route=${e.route} by=${by} target=${idOrDash(e.target)} status=${e.status} why=${e.why}`);
}

/** The `why` of a refusal another helper built (the ceiling, the placed-above check, the mod gate). */
export function whyOf(res: Response, fallback = "ceiling"): string {
  if (res.status === 503) return "unavailable";
  if (res.status === 401) return "not_signed_in";
  return fallback;
}

/** A JSON refusal: `{ error }` plus anything the client needs to act on it (a list of choices). */
export function refusalJson(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error, ...extra }, { status });
}
