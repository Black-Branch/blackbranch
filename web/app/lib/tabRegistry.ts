// The shared tab registry — the page tabs as equal-in-kind, consumed by BOTH
// hosts: the row under the video (the dock) and the chat bar. This file holds
// keys, labels and the pinned rule; WHERE each tab sits, and in what order, is
// the tab layout (tabLayout.ts). Each host renders its own
// content per key (a registry-level render cannot close over StreamView's
// props without a context god-object). tabRegistry.test.ts derives from
// SITE_TABS that every host guards every key — adding a tab starts here or
// the test fails.
//
// Registry contract: a tab's content renders while it is the ACTIVE tab, OR
// while a live pager motion holds it within ONE pane of the viewport
// (approach-mount). Both halves are literal `=== "key" &&` guards, never a
// hidden class — a slot whose content is not mounted is an empty pane-width
// spacer, so the pager's geometry never shifts under a gesture.
// A tab in a half of the side panel's split (splitPair.ts) is on screen, so it renders while it is
// in the half and the split is on screen, and unmounts when it leaves, like the active tab.
// Passing-through mounts are transient by construction (`snap-stop: always`
// means one pane per swipe). An APPROACH never latches Matrix: only a commit
// or a tab click sets `matrixOpened`, which is what keeps a Matrix/forum tab
// from restarting the /sync long-poll on page load or on a swipe past it (the
// lazy-start guard, matrixIdentity.test.ts).
//
// Persistence vs display are SEPARATE: the layout keeps keys the host cannot
// currently show (e.g. "vods" before any VOD loads) so arming survives;
// tabLayout `shownIn` filters for display and clampOpen picks a showable open tab.
//
// Adding a tab is deliberately THREE edits, each of which refuses to be
// forgotten: a SITE_TABS entry (here), a readiness answer per host (the
// TabReadiness Record is exhaustive, so both hosts stop compiling until they
// answer), and a `=== "key" &&` render guard per host (tabRegistry.test.ts).

export type SiteTabKey = "home" | "forums" | "news" | "vods" | "stream";
export type SiteTabDef = {
  key: SiteTabKey;
  label: string;
  /** Drawn BEFORE the Live/Matrix pair in the phone's DEFAULT row (Home);
   *  after that the person's order rules (tabLayout.ts). */
  leading?: true;
  /** Always armed and never closable (Home): the layout puts a missing pinned
   *  key back, refuses to close it, and neither host draws a ✕ on it. It
   *  MOVES like any tab. */
  pinned?: true;
  /** This tab cannot take a half of the side panel's split (splitPair.ts), and why — one sentence a
   *  person reads, shown as the "Open beside …" menu row's disabled hint. Absent = any half. No tab
   *  carries it today (task 95: no two panes share a connection, a poll or a player). */
  noSplit?: string;
};

// Hosts never read this list: they draw what the layout's `shownIn` returns,
// so no host can re-filter it into a second availability rule. Read by
// tabLayout.ts (labels, defaults, the + picker) and by the guard tests, which
// check every key has a render guard in BOTH hosts.
export const SITE_TABS: readonly SiteTabDef[] = [
  { key: "home", label: "Home", leading: true, pinned: true },
  { key: "forums", label: "Forums" },
  { key: "news", label: "News" },
  { key: "vods", label: "VODs" },
  // Admin-only: both hosts answer its readiness with the viewer's is_admin, so for anyone else it
  // is never drawn, offered or mounted.
  { key: "stream", label: "Stream" },
];

export const DOCK_DEFAULT_ARMED: readonly SiteTabKey[] = ["home", "forums", "news", "vods", "stream"];
export const CHATBAR_DEFAULT_ARMED: readonly SiteTabKey[] = ["home", "news", "stream"];

const ALL_KEYS: readonly string[] = SITE_TABS.map((t) => t.key);
const PINNED_KEYS: readonly SiteTabKey[] = SITE_TABS.filter((t) => t.pinned).map((t) => t.key);

/** A tab the user can never remove. Hosts read it for `closable`. */
export function isPinnedTab(key: SiteTabKey): boolean {
  return PINNED_KEYS.includes(key);
}

/** Pinned keys the list lacks go back IN FRONT, in registry order; a pinned
 *  key the user's list already has keeps the user's place for it. */
function withPinned(list: readonly SiteTabKey[]): SiteTabKey[] {
  return [...PINNED_KEYS.filter((k) => !list.includes(k)), ...list];
}

/** The ONE place an untrusted string (storage, a URL, a DOM value) becomes a
 *  registry key — so a new tab needs no new narrowing anywhere. */
export function isSiteTabKey(v: unknown): v is SiteTabKey {
  return typeof v === "string" && ALL_KEYS.includes(v);
}

/** An old armed list (`dock_armed` / `chat_armed`, before the tab layout) →
 *  armed keys; tabLayout.ts reads a device's old rows through it. Unknown keys
 *  drop, dupes collapse, order kept. `[]` is a VALID stored choice (user closed
 *  everything closable); only nothing-stored / unparseable falls back. Pinned
 *  keys (Home) are always present. */
export function readArmed(raw: string | null, fallback: readonly SiteTabKey[]): SiteTabKey[] {
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return withPinned([...new Set(parsed.filter(isSiteTabKey))]);
    } catch { /* unparseable → fallback */ }
  }
  return withPinned([...fallback]);
}

/** Per key: has this tab anything to show in THIS host right now? Only the
 *  host holds the data, so the host answers — but EXHAUSTIVELY, by type. A new
 *  SiteTabKey fails to compile in every host until each has made a decision,
 *  the same discipline stream-api's COIN_KINDS table uses for money. */
export type TabReadiness = Record<SiteTabKey, boolean>;

/** Keep an open choice on a showable tab: not shown → first shown → null.
 *  null (collapsed) is preserved — a space change never uncollapses. */
export function clampOpen(open: SiteTabKey | null, shown: readonly SiteTabKey[]): SiteTabKey | null {
  if (open === null) return null;
  return shown.includes(open) ? open : (shown[0] ?? null);
}

/** The open tab after closing (x-ing) one. Closing the open tab moves to the
 *  first remaining; closing another leaves the open choice alone. */
export function openAfterClose(
  open: SiteTabKey | null, closed: SiteTabKey, remaining: readonly SiteTabKey[],
): SiteTabKey | null {
  if (open === null) return null;
  if (open !== closed && remaining.includes(open)) return open;
  return remaining[0] ?? null;
}

/** The one-time arm at a tab's release (tabLayout `armOnceIn`): a device
 *  that already had a layout gets the tab added ONCE per scope; the flag says
 *  never again — closing the tab afterwards is respected. "dock" is the
 *  computer's flag, "chat" the phone row's (names kept from before the layout,
 *  so a device's spent flags stay spent). Forums arms on the computer only. */
export function armFlagKey(key: SiteTabKey, host: "dock" | "chat"): string {
  return `${key}_armed_v1:${host}`;
}
