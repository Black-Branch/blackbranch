// The side panel's split (task 95, k's list item 10: "any tab drawn over another can be split, and
// every split has a clear way to unsplit"): ANY two tabs of the side panel's bar side by side.
//
// Stored per device in localStorage `chat_split` = {v:1, pair:{left,right}} or {v:1, pair:null}
// (apart), like the tab layout (tabLayout.ts) — a split is a layout of a screen, not of a person;
// the phone row never splits (a split needs a 640 px panel). It replaced the boolean `chatSplit`
// (absent = Live + Community joined): with no new value the old one decides, ONCE — the hook
// writes the new value and removes the old key, and nothing writes the old key again.
//
// A stored pair shows only while the bar shows both of its tabs (`shownPair`): a tab closed, moved
// under the video, switched off or not ready yet means no split, silently, and the pair stays
// stored, so the split comes back with the tab. Left and right follow the bar's order. The one
// exception is the Replay tab, which is in the bar only while a past stream plays: a pair holding it
// ends when it leaves (useChatSplitView), so the next past stream never brings a split back.

import { SITE_TABS, isSiteTabKey, type SiteTabDef } from "./tabRegistry.ts";
import { REPLAY_TAB, isTabKey, tabLabel, type BarKey } from "./tabLayout.ts";

export type SplitPair = { readonly left: BarKey; readonly right: BarKey };

const isBarKey = (v: unknown): v is BarKey => v === REPLAY_TAB || isTabKey(v);

/** The pair a device that never chose has, and the old boolean's "joined": Live + Community. */
const DEFAULT_PAIR: SplitPair = { left: "live", right: "matrix" };

export const SPLIT_KEY = "chat_split";
/** The retired boolean ("0" = apart). Read once for the amnesty, then removed. */
export const LEGACY_SPLIT_KEY = "chatSplit";

/** The stored value → a pair, or null (apart). `raw` null = nothing stored yet: the old boolean decides. */
export function readSplit(raw: string | null, legacy: string | null): SplitPair | null {
  if (raw === null) return legacy === "0" ? null : DEFAULT_PAIR;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || (v as { v?: unknown }).v !== 1) return null;
    const p = (v as { pair?: unknown }).pair;
    if (!p || typeof p !== "object") return null;
    const { left, right } = p as { left?: unknown; right?: unknown };
    return isBarKey(left) && isBarKey(right) && left !== right ? { left, right } : null;
  } catch {
    return null;
  }
}

export function writeSplit(p: SplitPair | null): string {
  return JSON.stringify({ v: 1, pair: p ? { left: p.left, right: p.right } : null });
}

/** The registry's word on a tab: the reason it cannot take a half (SiteTabDef.noSplit), or null.
 *  Live and Community always can. `defs` is the registry; a test hands a fixture. */
export function splitRefusal(k: BarKey, defs: readonly SiteTabDef[] = SITE_TABS): string | null {
  if (!isSiteTabKey(k)) return null;
  return defs.find((t) => t.key === k)?.noSplit ?? null;
}

/** Two tabs as a pair in the bar's order: the one further left in the bar is the left half. */
export function orderPair(a: BarKey, b: BarKey, row: readonly BarKey[]): SplitPair {
  return row.indexOf(a) <= row.indexOf(b) ? { left: a, right: b } : { left: b, right: a };
}

/** The stored pair as the bar can show it now, or null (no split): both tabs shown, neither refused. */
export function shownPair(p: SplitPair | null, row: readonly BarKey[], defs: readonly SiteTabDef[] = SITE_TABS): SplitPair | null {
  if (!p || !row.includes(p.left) || !row.includes(p.right)) return null;
  if (splitRefusal(p.left, defs) || splitRefusal(p.right, defs)) return null;
  return orderPair(p.left, p.right, row);
}

/**
 * The Split button's partner for the tab on screen: the tab looked at before it, else Live, else
 * Community (so a fresh panel joins Live + Community, as it always did). A tab the bar does not show,
 * the same tab, or a refused one is skipped; null = nothing can join it.
 */
export function splitPartner(
  active: BarKey, prev: BarKey | null, row: readonly BarKey[], defs: readonly SiteTabDef[] = SITE_TABS,
): BarKey | null {
  if (splitRefusal(active, defs)) return null;
  for (const k of [prev, "live", "matrix"] as const) {
    if (k && k !== active && row.includes(k) && !splitRefusal(k, defs)) return k;
  }
  return null;
}

/** What is on screen: both halves while the tab looked at is one of them; that one tab otherwise. */
export function onScreenKeys(p: SplitPair | null, active: BarKey): BarKey[] {
  return p && (p.left === active || p.right === active) ? [p.left, p.right] : [active];
}

export function pairNames(p: SplitPair): readonly [string, string] {
  return [tabLabel(p.left), tabLabel(p.right)];
}
