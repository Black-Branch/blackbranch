// The tab layout — which tab group holds which tab, in what order. One model
// for every tab the site draws in a tab row: the registry's page tabs
// (tabRegistry.ts) and the side panel's two chat panes.
//
// Three groups, two scopes. On a computer the two groups are the row under the
// video ("under", the dock) and the side panel's top bar ("side"); a tab lives
// in at most one of them. A phone has one bar ("phone"), with its own list —
// the phone and the computer layouts of one device are separate, the way the
// two armed lists were before (a narrow window must not rearrange the wide
// one). The groups themselves never move; only tabs move between and within them.
//
// Persistence is per device (localStorage `tab_layout`, v1). A device with no
// v1 layout reads the two old armed lists (`dock_armed`, `chat_armed`) and
// gets exactly the rows it drew before: page tabs in registry order, Home
// first and the chat pair after it on the phone.
//
// Live, Matrix and Home are FIXED: always in their scope, never closable. A
// stored layout missing one gets it back at its default place. Whether a tab
// may sit in a group is `canPlace` — the chat pair stays in the side panel on
// a computer (its composer, split view and windows belong to that column).

import {
  SITE_TABS, DOCK_DEFAULT_ARMED, CHATBAR_DEFAULT_ARMED, isSiteTabKey, isPinnedTab, readArmed,
  type SiteTabKey, type SiteTabDef, type TabReadiness,
} from "./tabRegistry.ts";
import { COMMUNITY } from "./communityName.ts";

export type ChatPaneKey = "live" | "matrix";
/** Every key a tab row can hold. The two sets are disjoint. */
export type TabKey = ChatPaneKey | SiteTabKey;
export type TabGroup = "under" | "side" | "phone";
export type TabScope = "desk" | "phone";
export type TabLayout = Record<TabGroup, TabKey[]>;

const CHAT_KEYS: readonly ChatPaneKey[] = ["live", "matrix"];

export function isChatPaneKey(v: unknown): v is ChatPaneKey {
  return v === "live" || v === "matrix";
}

export function isTabKey(v: unknown): v is TabKey {
  return isChatPaneKey(v) || isSiteTabKey(v);
}

/** Never closable, always present in its scope: the chat pair and the pinned page tabs (Home). */
export function isFixedTab(key: BarKey): boolean {
  return key === REPLAY_TAB || isChatPaneKey(key) || isPinnedTab(key);
}

export function scopeOf(group: TabGroup): TabScope {
  return group === "phone" ? "phone" : "desk";
}

function groupsIn(scope: TabScope): readonly TabGroup[] {
  return scope === "phone" ? ["phone"] : ["under", "side"];
}

/** May this tab sit in this group? The chat pair stays in the side panel on a computer. */
export function canPlace(key: TabKey, group: TabGroup): boolean {
  return !(group === "under" && isChatPaneKey(key));
}

/** The side panel's Replay tab: a past stream's chat, in the bar only while a replay plays. It is
 *  no layout's: never stored, armed, moved, closed or split. */
export const REPLAY_TAB = "replay";
/** Every key the side panel's bar can show: the layout's tabs and the Replay tab. */
export type BarKey = TabKey | typeof REPLAY_TAB;
/** What the bar shows in place of Live or Community: a page tab or the Replay tab. */
export type ContentKey = SiteTabKey | typeof REPLAY_TAB;

/** The bar's keys with the Replay tab after Live while a replay plays (first when Live is not shown). */
export function withReplay(row: readonly TabKey[], replaying: boolean): BarKey[] {
  if (!replaying) return [...row];
  const at = row.indexOf("live") + 1;
  return [...row.slice(0, at), REPLAY_TAB, ...row.slice(at)];
}

/** A label for every key — the page tabs' come from the registry. */
export function tabLabel(key: BarKey): string {
  if (key === REPLAY_TAB) return "Replay";
  if (key === "live") return "Live";
  if (key === "matrix") return COMMUNITY;
  return SITE_TABS.find((t) => t.key === key)?.label ?? key;
}

const byRegistry = (keys: readonly SiteTabKey[]): SiteTabKey[] =>
  SITE_TABS.map((t) => t.key).filter((k) => keys.includes(k));

/** The phone row as it was drawn before layouts: leading tabs (Home), the chat pair, the rest. */
function phoneRow(armed: readonly SiteTabKey[]): TabKey[] {
  const sorted = byRegistry(armed);
  const leading = sorted.filter((k) => SITE_TABS.find((t) => t.key === k)?.leading);
  return [...leading, ...CHAT_KEYS, ...sorted.filter((k) => !leading.includes(k))];
}

export function defaultLayout(): TabLayout {
  return { under: [...DOCK_DEFAULT_ARMED], side: [...CHAT_KEYS], phone: phoneRow(CHATBAR_DEFAULT_ARMED) };
}

/** Where each fixed key goes back when a stored layout lacks it: its default group and index. */
const FIXED_HOME: Record<TabScope, readonly [TabKey, TabGroup, number][]> = {
  desk: [["home", "under", 0], ["live", "side", 0], ["matrix", "side", 1]],
  phone: [["home", "phone", 0], ["live", "phone", 1], ["matrix", "phone", 2]],
};

function sanitize(stored: Partial<Record<TabGroup, unknown>>): TabLayout {
  const out: TabLayout = { under: [], side: [], phone: [] };
  for (const scope of ["desk", "phone"] as const) {
    const seen = new Set<TabKey>();
    for (const g of groupsIn(scope)) {
      const list = stored[g];
      if (!Array.isArray(list)) continue;
      for (const k of list) {
        if (!isTabKey(k) || seen.has(k) || !canPlace(k, g)) continue;
        seen.add(k);
        out[g].push(k);
      }
    }
    for (const [k, g, i] of FIXED_HOME[scope]) {
      if (seen.has(k)) continue;
      out[g].splice(Math.min(i, out[g].length), 0, k);
    }
  }
  return out;
}

/**
 * The stored layout → a valid one. `raw` is the v1 value; when it is absent
 * or unreadable the two old armed lists decide (each may be null), so a
 * device keeps the rows it had.
 */
export function readLayout(raw: string | null, legacyDock: string | null, legacyChat: string | null): TabLayout {
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as { v?: unknown }).v === 1) {
        return sanitize(parsed as Partial<Record<TabGroup, unknown>>);
      }
    } catch { /* unreadable → the old lists */ }
  }
  return {
    under: byRegistry(readArmed(legacyDock, DOCK_DEFAULT_ARMED)),
    side: [...CHAT_KEYS],
    phone: phoneRow(readArmed(legacyChat, CHATBAR_DEFAULT_ARMED)),
  };
}

export function writeLayout(l: TabLayout): string {
  return JSON.stringify({ v: 1, under: l.under, side: l.side, phone: l.phone });
}

/** The group holding `key` in this scope, or null when it is not armed there. */
export function groupOf(l: TabLayout, key: TabKey, scope: TabScope): TabGroup | null {
  return groupsIn(scope).find((g) => l[g].includes(key)) ?? null;
}

const copy = (l: TabLayout): TabLayout => ({ under: [...l.under], side: [...l.side], phone: [...l.phone] });

/**
 * Put `key` into `group` just before `before` (null, or a key not in that
 * group: at the end), taking it out of wherever it was in that scope. A
 * refused placement (`canPlace`) changes nothing.
 */
export function placeTab(l: TabLayout, key: TabKey, group: TabGroup, before: TabKey | null): TabLayout {
  if (!canPlace(key, group) || before === key) return copy(l);
  const next = copy(l);
  for (const g of groupsIn(scopeOf(group))) next[g] = next[g].filter((k) => k !== key);
  const at = before === null ? -1 : next[group].indexOf(before);
  if (at < 0) next[group].push(key);
  else next[group].splice(at, 0, key);
  return next;
}

/**
 * Move a tab one place left (-1) or right (+1) among the tabs its row SHOWS
 * (`shown`, in row order) — a hidden tab between two shown ones is not a step.
 * At either end nothing changes.
 */
export function nudgeTab(l: TabLayout, key: TabKey, dir: -1 | 1, group: TabGroup, shown: readonly TabKey[]): TabLayout {
  const i = shown.indexOf(key);
  const neighbour = i < 0 ? undefined : shown[i + dir];
  if (neighbour === undefined) return copy(l);
  if (dir < 0) return placeTab(l, key, group, neighbour);
  const list = l[group].filter((k) => k !== key);
  return placeTab(l, key, group, list[list.indexOf(neighbour) + 1] ?? null);
}

/**
 * Arm `key` at the end of `group` unless its scope already holds it somewhere.
 *
 * @test-only its production caller is armOnceIn, in this file; exported so
 * tabLayout.test.ts can pin that arming never pulls a tab across from the other row.
 */
export function armIn(l: TabLayout, key: TabKey, group: TabGroup): TabLayout {
  return groupOf(l, key, scopeOf(group)) ? copy(l) : placeTab(l, key, group, null);
}

/** Close (un-arm) a tab in this scope. Fixed tabs refuse. */
export function closeIn(l: TabLayout, key: TabKey, scope: TabScope): TabLayout {
  if (isFixedTab(key)) return copy(l);
  const next = copy(l);
  for (const g of groupsIn(scope)) next[g] = next[g].filter((k) => k !== key);
  return next;
}

/** Per page tab: has this host anything to show (tabRegistry TabReadiness)? The chat pair is always ready. */
type LayoutReadiness = TabReadiness;

const readyKey = (ready: LayoutReadiness, k: TabKey) => isChatPaneKey(k) || ready[k];

/** The keys a group's row draws, in the person's order: armed there AND ready. */
export function shownIn(l: TabLayout, group: TabGroup, ready: LayoutReadiness): TabKey[] {
  return l[group].filter((k) => readyKey(ready, k));
}

/** What a group's + offers: ready page tabs not armed anywhere in its scope. */
export function unarmedIn(l: TabLayout, scope: TabScope, ready: LayoutReadiness): SiteTabDef[] {
  return SITE_TABS.filter((t) => ready[t.key] && groupOf(l, t.key, scope) === null);
}

/**
 * The one-time arm at a tab's release (tabRegistry `armFlagKey`): a device
 * that had a stored layout gets `key` added ONCE in this scope, into the
 * scope's first group; the flag says never again. null = nothing to write (a
 * fresh device's default already carries it, the flag is set, or it is armed).
 */
export function armOnceIn(
  l: TabLayout, hadStored: boolean, flag: string | null, scope: TabScope, key: SiteTabKey,
): TabLayout | null {
  if (flag === "1" || !hadStored || groupOf(l, key, scope) !== null) return null;
  return armIn(l, key, scope === "phone" ? "phone" : "under");
}
