// Quiet hours: a person's own window (an IANA zone, a start and an end minute of the day in it),
// judged at SEND time on the server, so a change of season, a trip or a restart never moves it.
// During the window nothing is sent to any of their devices: a go-live or an announcement is
// dropped (old news by morning); a direct message, a mention or a report is held, and all of those
// arrive as ONE summary when the window ends. Pure; pushSender.ts applies it.

import type { Payload } from "./pushSender.ts";

export type Quiet = { zone: string; start: number; end: number };
export type QuietState = { quiet: false } | { quiet: true; endsAt: number };

const formats = new Map<string, Intl.DateTimeFormat | null>();
function format(zone: string): Intl.DateTimeFormat | null {
  if (!formats.has(zone)) {
    let f: Intl.DateTimeFormat | null = null;
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    } catch { f = null; }
    if (formats.size > 500) formats.clear();
    formats.set(zone, f);
  }
  return formats.get(zone) ?? null;
}

/** An IANA zone name this runtime knows (what the browser reported when the person saved it).
 *  @test-only exported so the test holds names to it; quietInput is its caller. */
export function zoneOk(zone: unknown): zone is string {
  return typeof zone === "string" && zone.length >= 1 && zone.length <= 64 && /^[A-Za-z0-9_+\-/]+$/.test(zone) && format(zone) !== null;
}

/** The wall clock in `zone` at instant `ms`, as minutes on a UTC-like scale (comparable, DST-free). */
function wall(ms: number, f: Intl.DateTimeFormat): { y: number; mo: number; d: number; min: number; scale: number } {
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  const min = p.hour! * 60 + p.minute!;
  return { y: p.year!, mo: p.month!, d: p.day!, min, scale: Date.UTC(p.year!, p.month! - 1, p.day!) / 60_000 + min };
}

/** The first instant after `after` whose wall clock in the zone reads `target` (minutes on the
 *  wall scale) or later: the end of a window. A wall time that does not exist (the hour skipped when
 *  the clocks go forward) ends at the first instant after it. */
function instantOf(target: number, after: number, f: Intl.DateTimeFormat): number {
  const guess = target * 60_000;
  const off = (t: number) => wall(t, f).scale * 60_000 - Math.floor(t / 60_000) * 60_000;
  const a = guess - off(guess);
  const b = guess - off(a);
  const exact = [a, b].filter((t) => wall(t, f).scale === target && t > after).sort((x, y) => x - y);
  if (exact.length) return exact[0]!;
  // In a gap: the first minute whose wall reads at or past the target lies between the two guesses.
  let lo = Math.min(a, b), hi = Math.max(a, b);
  if (wall(hi, f).scale < target) hi += 3 * 3600_000;
  while (hi - lo > 60_000) {
    const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
    if (wall(mid, f).scale >= target) hi = mid; else lo = mid;
  }
  return hi;
}

/** Is `nowMs` inside the window, and if so when does it end? Off or an unknown zone → never quiet. */
export function quietState(nowMs: number, q: Quiet | null): QuietState {
  if (!q || q.start === q.end) return { quiet: false };
  const f = format(q.zone);
  if (!f) return { quiet: false };
  const w = wall(nowMs, f);
  const crosses = q.start > q.end;
  const inside = crosses ? w.min >= q.start || w.min < q.end : w.min >= q.start && w.min < q.end;
  if (!inside) return { quiet: false };
  // Ends today, or (a window crossing midnight, before midnight) tomorrow.
  const dayStart = w.scale - w.min;
  const target = dayStart + q.end + (crosses && w.min >= q.start ? 1440 : 0);
  return { quiet: true, endsAt: instantOf(target, nowMs, f) };
}

/** The card's request → a window, off, or a refusal. */
export function quietInput(b: { off?: unknown; zone?: unknown; start?: unknown; end?: unknown }): { ok: true; quiet: Quiet | null } | { ok: false; error: string } {
  if (b.off === true) return { ok: true, quiet: null };
  const minute = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1440;
  if (!zoneOk(b.zone)) return { ok: false, error: "your time zone is not one the site knows" };
  if (!minute(b.start) || !minute(b.end)) return { ok: false, error: "pick a start and an end time" };
  if (b.start === b.end) return { ok: false, error: "the start and the end are the same time" };
  return { ok: true, quiet: { zone: b.zone, start: b.start as number, end: b.end as number } };
}

const plural = (n: number, one: string) => `${n} new ${one}${n === 1 ? "" : "s"}`;

/** The one notification at the end of quiet hours: counts only — never who wrote or what. */
export function summaryPayload(c: { messages: number; reports: number }, site: string, icon: string): Payload {
  const parts = [c.messages ? plural(c.messages, "message") : "", c.reports ? plural(c.reports, "report") : ""].filter(Boolean);
  return {
    title: site.length > 80 ? `${site.slice(0, 79).trimEnd()}…` : site,
    body: `${parts.join(" and ")} while you were away`,
    url: c.messages ? "/community" : "/mod?place=reports",
    tag: "quiet-summary",
    icon,
  };
}
