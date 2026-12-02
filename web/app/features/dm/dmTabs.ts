// The DM tabs' model (ticket #235): which conversations have a tab at the top of the live chat, in
// what order, which carry a dot, which fold into "+N". Pure: DmHost holds the list, the strip
// (DmTabs.tsx) draws it. Spec: docs/superpowers/specs/2026-11-08-dm-tabs-design.md.
//
// The list is per device and per account (localStorage) and only ever written from a conversation
// that opened or arrived here; `reconcileTabs` holds it to the Matrix rooms whenever the client runs,
// so a tab can only show someone the viewer has a DM with. Nothing is stored server-side.

export type DmTab = {
  partner: string;
  username: string;
  /** Last opened or arrived (ms): the least recently used fold first, and a close newer than this
   *  (from any device) retires the tab. */
  at: number;
  /** The room a request came in (a tap re-opens the request window). */
  roomId?: string;
  /** A request not answered yet. */
  invite?: boolean;
  /** A line or request arrived while their window was not showing: the dot, until it shows. */
  fresh?: boolean;
};

const TABS_MIN = 2;
const TABS_MAX = 12;
/** Most tabs a device keeps at all; the oldest beyond it are dropped. */
const KEEP_MAX = 40;

/** The device's list for one account. */
export const tabsKey = (me: string): string => `bb_dmTabs:${me}`;

/** A tab for `t.partner`: a new one goes at the end (the right, like a browser's); an existing one
 *  keeps its place and takes the newer time, room and request state. Its dot is kept until seen. */
export function addTab(tabs: DmTab[], t: Omit<DmTab, "at">, now: number): DmTab[] {
  const at = tabs.findIndex((x) => x.partner === t.partner);
  if (at < 0) return [...tabs, { ...t, at: now }].slice(-KEEP_MAX);
  const old = tabs[at]!;
  const next: DmTab = {
    partner: old.partner,
    username: t.username || old.username,
    at: Math.max(old.at, now),
    ...((t.roomId ?? old.roomId) ? { roomId: t.roomId ?? old.roomId } : {}),
    ...((t.invite ?? old.invite) ? { invite: true } : {}),
    ...((old.fresh || t.fresh) ? { fresh: true } : {}),
  };
  return tabs.map((x, i) => (i === at ? next : x));
}

/** The tab goes (✕, Decline, Block, Leave, Close). The same list when there was none. */
export function removeTab(tabs: DmTab[], partner: string): DmTab[] {
  return tabs.some((t) => t.partner === partner) ? tabs.filter((t) => t.partner !== partner) : tabs;
}

/** Their window is showing: the dot goes, and an accepted request is a conversation. */
export function seenTab(tabs: DmTab[], partner: string, answered = false): DmTab[] {
  const t = tabs.find((x) => x.partner === partner);
  if (!t || (!t.fresh && !(answered && t.invite))) return tabs;
  return tabs.map((x) => {
    if (x.partner !== partner) return x;
    const rest: DmTab = { partner: x.partner, username: x.username, at: x.at, ...(x.roomId ? { roomId: x.roomId } : {}) };
    return answered || !x.invite ? rest : { ...rest, invite: true };
  });
}

/** Held to the Matrix rooms: a tab stays while the viewer has a private room or a DM request with
 *  the person and no close newer than the tab (`closed`, account data `dm_closed`, any device).
 *  `keep` spares the conversation in the window now (a draft has no room yet). */
export function reconcileTabs(tabs: DmTab[], has: (partner: string) => boolean, closed: Record<string, number>, keep: (partner: string) => boolean): DmTab[] {
  const next = tabs.filter((t) => keep(t.partner) || (has(t.partner) && !((closed[t.partner] ?? -1) >= t.at)));
  return next.length === tabs.length ? tabs : next;
}

/** What the strip shows: every tab while they fit (or `expanded`); past `max`, the least recently
 *  used that are not pinned, open or dotted fold into "+N" (one place is kept for it).
 *  `collapsible`: unfolded past the max, so the strip offers to fold again. */
export function foldTabs(tabs: DmTab[], o: { max: number; expanded: boolean; keep: (t: DmTab) => boolean }): { shown: DmTab[]; folded: number; collapsible: boolean } {
  const max = Math.min(TABS_MAX, Math.max(TABS_MIN, Math.round(o.max)));
  if (tabs.length <= max) return { shown: tabs, folded: 0, collapsible: false };
  if (o.expanded) return { shown: tabs, folded: 0, collapsible: true };
  const want = tabs.length - (max - 1);
  const out = new Set(tabs.filter((t) => !o.keep(t)).sort((a, b) => a.at - b.at).slice(0, want).map((t) => t.partner));
  const shown = tabs.filter((t) => !out.has(t.partner));
  return { shown, folded: out.size, collapsible: false };
}

/** The dot: only with the setting on, never on the conversation showing, and for a line or request
 *  that arrived unseen or a room the client counts unread. */
export function showsDot(t: DmTab, o: { open: boolean; dotsOn: boolean; unread: number }): boolean {
  return o.dotsOn && !o.open && (!!t.fresh || o.unread > 0);
}

/** The stored list; anything that is not a tab is dropped (a hand-edited or older value). */
export function parseTabs(raw: string | null): DmTab[] {
  if (!raw) return [];
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const out: DmTab[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (typeof o.partner !== "string" || !o.partner.startsWith("@") || typeof o.username !== "string" || typeof o.at !== "number" || !Number.isFinite(o.at)) continue;
    if (out.some((t) => t.partner === o.partner)) continue;
    out.push({
      partner: o.partner, username: o.username, at: o.at,
      ...(typeof o.roomId === "string" && o.roomId.startsWith("!") ? { roomId: o.roomId } : {}),
      ...(o.invite === true ? { invite: true } : {}),
      ...(o.fresh === true ? { fresh: true } : {}),
    });
  }
  return out.slice(-KEEP_MAX);
}

export const serializeTabs = (tabs: DmTab[]): string => JSON.stringify(tabs);
