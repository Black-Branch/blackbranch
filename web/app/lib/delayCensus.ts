// Each viewer's delay behind live, in aggregate: the server half of app/lib/playerDelay.ts.
//
// It rides the source census (app/lib/sourceCensus.ts): the same 30 s poll carries `lag`, `mode`
// and `lm` beside `src` and `tab`, and the figure is kept on that tab's census entry — so it has the
// census's expiry, its cap and its sweep, and no map of its own. Once a minute
// (sourceCensusStore.ts) the fresh entries are summed into one journal line per source, mode and
// method. Nothing with a tab id leaves memory, and nothing is written to the database.
import type { CensusMap, CensusSource } from "./sourceCensus.ts";

export type DelaySample = { mode: string; method: string; lag: number | null };

/** The pairings a real player sends: source / mode / method. Anything else is dropped. */
const ALLOWED = new Set([
  "native/webrtc/ntp", "native/hls/pdt", "native/hls/edge",
  "twitch/-/api", "twitch/-/none", "youtube/-/none", "kick/-/none", "streamplace/-/none",
]);

/** Read the delay params of one poll, strictly: a known pairing and a figure 0–120 s or "unknown". */
export function parseDelay(source: CensusSource, params: URLSearchParams): DelaySample | null {
  const raw = params.get("lag");
  const method = params.get("lm") ?? "";
  const mode = params.get("mode") ?? "-";
  if (raw === null || !ALLOWED.has(`${source}/${mode}/${method}`)) return null;
  if (raw === "unknown") return { mode, method, lag: null };
  if (!/^\d{1,3}(\.\d)?$/.test(raw)) return null;
  const lag = Number(raw);
  return lag <= 120 ? { mode, method, lag } : null;
}

// Both read a non-empty sorted list (delayLines calls them only when n > 0); `?? 0` is for the type.
/** The value at fraction q of sorted values (nearest rank). */
function rank(sorted: number[], q: number): number {
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? 0;
}

/** The middle of sorted values (the mean of the two middles for an even count). */
function median(sorted: number[]): number {
  const m = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[m] ?? 0) : ((sorted[m - 1] ?? 0) + (sorted[m] ?? 0)) / 2;
}

/**
 * One journal line per source, mode and method among the entries fresh at `now`:
 * `[delay] source=native mode=webrtc m=ntp n=4 median=3.1 p90=4.8 unknown=1`. `n` counts measured
 * figures, `unknown` the tabs that could not measure; median and p90 appear only when n > 0.
 */
export function delayLines(map: CensusMap, now: number, ttlMs: number): string[] {
  const groups = new Map<string, { lags: number[]; unknown: number }>();
  for (const v of map.values()) {
    if (!v.delay || now - v.at >= ttlMs) continue;
    const key = `source=${v.source} mode=${v.delay.mode} m=${v.delay.method}`;
    const g = groups.get(key) ?? { lags: [], unknown: 0 };
    if (v.delay.lag === null) g.unknown += 1;
    else g.lags.push(v.delay.lag);
    groups.set(key, g);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, g]) => {
    const sorted = g.lags.sort((a, b) => a - b);
    const stats = sorted.length ? ` median=${median(sorted).toFixed(1)} p90=${rank(sorted, 0.9).toFixed(1)}` : "";
    return `[delay] ${key} n=${sorted.length}${stats} unknown=${g.unknown}`;
  });
}
