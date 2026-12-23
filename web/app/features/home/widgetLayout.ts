// Home's widget layout: which cards Home shows, in what order, how many columns wide and how many
// rows tall, and the few settings each card has. Pure — no React, no storage — so the stored forms
// (the person's, the site's) are tested here and the page only renders the answer.
//
// Three layers, each over the one below: the PRODUCT's default (WIDGETS order) ⊕ the SITE's
// layout (an admin's, instance key home.layout) ⊕ the PERSON's own (the home_layout setting,
// synced per device class, so a phone and a computer keep their own). A layer lists widgets in
// its order; a widget a layer does not name (one added after it was saved) takes its place from
// the layer below, after the nearest widget before it there. A stored form is a short string
// ("2:" + one token per widget), because a settings value syncs only up to 256 characters.
//
// Token (task 102, the grid of cells): [-]id[.w1|.w2|.w3|.wf][.h<rows>][.F][.<switch><0|1>]…[.<choice>=<value>]…
// "-" = hidden (in the Add-a-card tray); w = width in columns, f = the whole line (its own value,
// never "4": a card saved wider than the columns on screen takes the whole line there and keeps
// what was saved); h = height in grid rows (list cards only; absent = the card's default); F =
// folded to its title line; then each switch that differs from its default, then each choice
// that differs (`value` is [a-z0-9]{1,8}). Anything unreadable is dropped part by part, never the
// whole layout; an unknown widget id is dropped.
//
// "1:" (before task 102: three widths and three list lengths) still reads: width 1 → 1, 2 → 2,
// f → the whole line, "s" (the own card beside the cards) → 1 with the own card moved first; a
// list length → the rows that show the same number of lines (cardRows.ts). Reading never rewrites
// a stored string: only an edit writes, and it writes "2:".
//
// The own card ("me": the person's profile card signed in, the sign-in card signed out) is a card
// like the others. Signed out it is never hidden: the page must always offer a way to sign in
// (signInKept). Its three section folds are switches: t stats, s status, a account half folded.

import { linesIn, rowsFor, ME_MIN_ROWS, type LineFacts } from "./cardRows.ts";
import { DEFAULT_CHOICES, type HomeChoices, type ThreadSort } from "../../lib/homeChoices.ts";

export type HomeWidgetId = "me" | "status" | "vods" | "threads" | "highlights" | "boards" | "news" | "here";
/** Width in columns; "f" = the whole line. */
export type CardWidth = 1 | 2 | 3 | "f";

type SwitchDef = { key: string; label: string; on: boolean };
export type ChoiceDef = {
  key: string;
  label: string;
  /** The fixed values; a `free` choice also takes any short id (a forum or a feed, by shortId),
   *  which the server checks against what the install has. */
  values: readonly { v: string; label: string }[];
  def: string;
  free?: true;
};

export type HomeWidgetDef = {
  id: HomeWidgetId;
  title: string;
  /** The title on a phone when the widget keeps its own shape (VODs: "Last stream"). */
  narrowTitle?: string;
  defW: CardWidth;
  /** Rows with no choice made; null = the card's own (cardSizes.ts). */
  defH: number | null;
  /** The fewest rows it can still show something useful at (list cards). */
  minH: number;
  /** A list card: whole lines from its rows (cardSizes.ts). */
  list: boolean;
  /** Takes a height from the person: every list card, and the own card (its sections give way
   *  when it is shorter than they need). The others have the height their content needs. */
  sized: boolean;
  /** Lines the list shows with no height chosen (list cards). */
  defLines: number;
  /** Switches: each changes what the card shows. */
  options: readonly SwitchDef[];
  /** Content choices, set on the card itself in normal use (task 102). */
  choices: readonly ChoiceDef[];
  /** In the Add-a-card tray until someone adds it. */
  hiddenByDefault?: true;
  /** No height chosen = a shape of its own per column count (VODs: one big still on one column,
   *  three lines on more), so a chosen height is kept even when it equals one of those. */
  ownShape?: true;
  /** Its title is state (the Leaderboard's is the board it shows), so there is no title switch. */
  ownTitle?: true;
};

const TITLE: SwitchDef = { key: "t", label: "Title", on: true };
const ALL = { v: "all", label: "All" };

// The product's order: the own card → what's going on → VODs → threads → highlights →
// leaderboard → news; Here now starts in the tray.
export const WIDGETS: readonly HomeWidgetDef[] = [
  { id: "me", title: "Your profile", defW: 1, defH: null, minH: ME_MIN_ROWS, list: false, sized: true, defLines: 0, ownTitle: true, choices: [],
    // The own card's sections, each folded on its own (k: "account half folded, status folded, stats
    // folded"). The account starts half folded, as Home's own card always drew it.
    options: [{ key: "t", label: "Stats", on: false }, { key: "s", label: "Status", on: false }, { key: "a", label: "Account", on: true }] },
  // Two columns: beside the own card wherever three or four fit (the column Home's own card always
  // had); on two columns the own card takes the whole line above it.
  { id: "status", title: "What's going on", defW: 2, defH: null, minH: 1, list: false, sized: false, defLines: 0, choices: [],
    options: [TITLE, { key: "n", label: "Next stream", on: true }, { key: "c", label: "Other streamers live", on: true }] },
  { id: "vods", title: "Latest VODs", narrowTitle: "Last stream", defW: 1, defH: null, minH: 3, list: true, sized: true, defLines: 3, ownShape: true, choices: [],
    options: [TITLE, { key: "p", label: "Pictures", on: true }] },
  { id: "threads", title: "Active threads", defW: 1, defH: null, minH: 2, list: true, sized: true, defLines: 4,
    options: [TITLE, { key: "p", label: "Pictures", on: true }, { key: "d", label: "Replies, room and time", on: true }],
    choices: [
      { key: "o", label: "Sort", def: "a", values: [{ v: "a", label: "Latest activity" }, { v: "n", label: "Newest" }, { v: "r", label: "Most replies" }] },
      { key: "f", label: "Forum", def: "all", values: [ALL], free: true },
    ] },
  { id: "highlights", title: "Highlights", defW: 1, defH: null, minH: 3, list: true, sized: true, defLines: 4, choices: [],
    options: [TITLE, { key: "d", label: "Who and when", on: true }] },
  { id: "boards", title: "Leaderboard", defW: 1, defH: null, minH: 3, list: true, sized: true, defLines: 10, ownTitle: true, choices: [],
    options: [{ key: "c", label: "Board choices", on: true }, { key: "w", label: "Stream · Week · Month · All", on: true }] },
  { id: "news", title: "News", defW: 1, defH: null, minH: 3, list: true, sized: true, defLines: 4,
    options: [TITLE, { key: "p", label: "Pictures", on: true }, { key: "d", label: "Source and time", on: true }],
    choices: [{ key: "f", label: "Source", def: "all", values: [ALL], free: true }] },
  { id: "here", title: "Here now", defW: 1, defH: null, minH: 1, list: false, sized: false, defLines: 0, hiddenByDefault: true, choices: [],
    options: [TITLE, { key: "c", label: "In Community", on: true }] },
];

const DEF = new Map(WIDGETS.map((w) => [w.id, w]));
const VERSION = "2:";
const V1 = "1:";
const MAX_H = 40;
const VALUE = /^[a-z0-9]{1,8}$/;

/** One widget as a layer places it. `h` null = the card's default; `opts` holds only choices made:
 *  "0" | "1" for a switch, a short value for a choice. */
export type Placement = {
  id: HomeWidgetId;
  w: CardWidth;
  h: number | null;
  hidden: boolean;
  /** Folded to its title line (in normal use as well as in Edit layout). */
  folded: boolean;
  opts: Readonly<Record<string, string>>;
};
export type HomeLayout = readonly Placement[];

export function widgetDef(id: HomeWidgetId): HomeWidgetDef {
  return DEF.get(id)!;
}

/** The product's layout: every widget, in WIDGETS order, at its defaults. */
export function productLayout(): HomeLayout {
  return WIDGETS.map((w) => ({ id: w.id, w: w.defW, h: w.defH, hidden: !!w.hiddenByDefault, folded: false, opts: {} }));
}

// ── what a placement shows ──────────────────────────────────────────────────────────────

export function optionOn(p: Placement, key: string): boolean {
  const v = p.opts[key];
  if (v === "1") return true;
  if (v === "0") return false;
  return widgetDef(p.id).options.find((o) => o.key === key)?.on ?? true;
}

/** A choice's value: the one made, or the choice's default. */
export function choiceOf(p: Placement, key: string): string {
  const c = widgetDef(p.id).choices.find((x) => x.key === key);
  return p.opts[key] ?? c?.def ?? "";
}

/** What the layout asks Home's server for (lib/homeChoices.ts): Active threads' order and forum,
 *  News' source. A hidden card asks nothing. */
export function homeChoicesOf(layout: HomeLayout): HomeChoices {
  const t = layout.find((p) => p.id === "threads" && !p.hidden);
  const n = layout.find((p) => p.id === "news" && !p.hidden);
  return {
    sort: (t ? choiceOf(t, "o") : DEFAULT_CHOICES.sort) as ThreadSort,
    forum: t ? choiceOf(t, "f") : DEFAULT_CHOICES.forum,
    source: n ? choiceOf(n, "f") : DEFAULT_CHOICES.source,
  };
}

/** The choices the server's first paint asks for: the site's layout under the person's cookie copy
 *  ((main)/page.tsx), exactly as the page will draw them. */
export function homeChoicesFor(site: string | null | undefined, mine: string | null | undefined): HomeChoices {
  return homeChoicesOf(resolveLayout(site, mine));
}

/** The switches that change a list line's height, as this placement has them. */
function lineFacts(p: Placement): LineFacts {
  const on = (k: string) => optionOn(p, k);
  const def = widgetDef(p.id);
  return {
    title: !def.ownTitle && on("t"),
    details: def.options.some((o) => o.key === "d") ? on("d") : true,
    pictures: def.options.some((o) => o.key === "p") ? on("p") : false,
    chips: p.id === "boards" ? on("c") : false,
  };
}

/** A list card's rows with no height chosen: the rows its default lines need. */
export function defaultRows(p: Placement): number {
  const def = widgetDef(p.id);
  return def.list ? rowsFor(p.id, def.defLines, lineFacts(p)) : 1;
}

/** Whole lines a list card of `rows` shows: never fewer than one. */
export function listLines(p: Placement, rows: number): number {
  return Math.max(1, linesIn(p.id, rows, lineFacts(p)));
}

// ── the stored form ─────────────────────────────────────────────────────────────────────

function readSwitch(def: HomeWidgetDef, opts: Record<string, string>, k: string, v: string): boolean {
  const o = def.options.find((x) => x.key === k);
  if (!o || (v !== "0" && v !== "1")) return false;
  if ((v === "1") !== o.on) opts[k] = v; else delete opts[k];
  return true;
}

function readChoice(def: HomeWidgetDef, opts: Record<string, string>, k: string, v: string): void {
  const c = def.choices.find((x) => x.key === k);
  if (!c || !VALUE.test(v)) return;
  if (!c.values.some((x) => x.v === v) && !(c.free && v.length === 6)) return;
  if (v === c.def) delete opts[k]; else opts[k] = v;
}

function parseToken2(raw: string): Placement | null {
  const [head, ...parts] = raw.split(".");
  const hidden = head!.startsWith("-");
  const def = DEF.get((hidden ? head!.slice(1) : head) as HomeWidgetId);
  if (!def) return null;
  const p = { id: def.id, w: def.defW, h: def.defH, hidden, folded: false, opts: {} as Record<string, string> };
  for (const part of parts) {
    if (part === "F") { p.folded = true; continue; }
    const eq = part.indexOf("=");
    if (eq === 1) { readChoice(def, p.opts, part[0]!, part.slice(2)); continue; }
    const k = part[0]!, v = part.slice(1);
    if (k === "w" && /^[123f]$/.test(v)) { p.w = v === "f" ? "f" : (Number(v) as CardWidth); continue; }
    if (k === "h" && /^\d{1,2}$/.test(v)) {
      const n = Number(v);
      if (def.sized && n >= 1 && n <= MAX_H) p.h = Math.max(def.minH, n);
      continue;
    }
    readSwitch(def, p.opts, k, v);
  }
  return p;
}

// "1:" (before task 102). Its list lengths, for the conversion: the lines each size showed.
const V1_LINES: Partial<Record<HomeWidgetId, Readonly<Record<string, number>>>> = {
  vods: { s: 1, m: 3, l: 6 },
  threads: { s: 2, m: 4, l: 8 },
  highlights: { s: 2, m: 4, l: 8 },
  boards: { s: 3, m: 5, l: 10 },
  news: { s: 2, m: 4, l: 8 },
};

function parseToken1(raw: string): (Placement & { beside: boolean }) | null {
  const [head, ...parts] = raw.split(".");
  const hidden = head!.startsWith("-");
  const def = DEF.get((hidden ? head!.slice(1) : head) as HomeWidgetId);
  if (!def) return null;
  const p = { id: def.id, w: def.defW, h: def.defH, hidden, folded: false, opts: {} as Record<string, string>, beside: false };
  let size: string | null = null;
  for (const part of parts) {
    const k = part[0], v = part.slice(1);
    if (part === "F") p.folded = true;
    else if (k === "w" && v === "s") { if (def.id === "me") { p.w = 1; p.beside = true; } }
    else if (k === "w" && (v === "1" || v === "2" || v === "f")) p.w = v === "f" ? "f" : (Number(v) as CardWidth);
    else if (k === "r" && /^[sml]$/.test(v) && V1_LINES[def.id]) size = v;
    else if (k) readSwitch(def, p.opts, k, v);
  }
  // Before task 102 the own card's default was "beside the cards": a "1:" token for it with no
  // width part sat beside them.
  if (def.id === "me" && !parts.some((x) => x[0] === "w")) p.beside = true;
  // A list length → the rows that show the same number of lines (a default length stays default).
  const lines = size ? V1_LINES[def.id]![size]! : null;
  if (lines !== null && (lines !== def.defLines || def.ownShape)) p.h = Math.max(def.minH, rowsFor(def.id, lines, lineFacts(p)));
  return p;
}

/** A stored layout, read token by token; null when there is none or it is not a known format. */
export function parseLayout(raw: string | null | undefined): HomeLayout | null {
  if (!raw) return null;
  const v1 = raw.startsWith(V1);
  if (!v1 && !raw.startsWith(VERSION)) return null;
  const seen = new Set<HomeWidgetId>();
  const out: Placement[] = [];
  let first: Placement | null = null;
  for (const tok of raw.slice(2).split(",")) {
    const r = !tok ? null : v1 ? parseToken1(tok) : parseToken2(tok);
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    const { id, w, h, hidden, folded, opts } = r;
    const p: Placement = { id, w, h, hidden, folded, opts };
    if ("beside" in r && r.beside) first = p; else out.push(p);
  }
  if (first) out.unshift(first);
  return out.length ? out : null;
}

/** The stored form of a layout: every widget it lists, in order, each with only what differs from
 *  the widget's defaults. Never longer than a settings value may be (widgetLayout.test.ts). */
export function serializeLayout(layout: HomeLayout): string {
  return VERSION + layout.map((p) => {
    const def = widgetDef(p.id);
    let t = (p.hidden ? "-" : "") + p.id;
    if (p.w !== def.defW) t += `.w${p.w}`;
    if (def.sized && p.h !== null && p.h !== def.defH) t += `.h${p.h}`;
    if (p.folded) t += ".F";
    for (const o of def.options) {
      const v = p.opts[o.key];
      if (v !== undefined && (v === "1") !== o.on) t += `.${o.key}${v}`;
    }
    for (const c of def.choices) {
      const v = p.opts[c.key];
      if (v !== undefined && v !== c.def) t += `.${c.key}=${v}`;
    }
    return t;
  }).join(",");
}

/** `over` on top of `base`: over's order and choices; a widget only base names goes after the
 *  nearest widget before it in base (or first, when none of those is placed). */
function mergeLayout(base: HomeLayout, over: HomeLayout | null): HomeLayout {
  if (!over) return base;
  const out = [...over];
  base.forEach((b, i) => {
    if (out.some((p) => p.id === b.id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((p) => p.id === base[j]!.id);
      if (k >= 0) { at = k + 1; break; }
    }
    out.splice(at, 0, b);
  });
  return out;
}

/** What Home shows for this viewer: the product's layout, under the site's, under the person's. */
export function resolveLayout(site: string | null | undefined, mine: string | null | undefined): HomeLayout {
  return mergeLayout(mergeLayout(productLayout(), parseLayout(site)), parseLayout(mine));
}

/** The cards on screen, in order: every placement `shown` answers true for, never a hidden one. DOM
 *  order is reading order is the order the grid places them in (gridPlace.ts). */
export function flowOf(layout: HomeLayout, shown: (id: HomeWidgetId) => boolean): Placement[] {
  return layout.filter((p) => !p.hidden && shown(p.id));
}

/** Signed out the own card is the sign-in card, and the page must always offer a way to sign in:
 *  a layout that closed the own card (signed in, on this device) shows it anyway. */
export function signInKept(layout: HomeLayout): HomeLayout {
  return layout.map((p) => (p.id === "me" && p.hidden ? { ...p, hidden: false } : p));
}

// ── edits (each returns a new layout; repeating one changes nothing more) ───────────────────

const edit = (layout: HomeLayout, id: HomeWidgetId, fn: (p: Placement) => Placement): HomeLayout =>
  layout.map((p) => (p.id === id ? fn(p) : p));

/** A card's size in cells. `h` applies to a list card only; its default rows store nothing. */
export function setSize(layout: HomeLayout, id: HomeWidgetId, w: CardWidth, h: number | null): HomeLayout {
  const def = widgetDef(id);
  if (!(w === "f" || w === 1 || w === 2 || w === 3)) return layout;
  return edit(layout, id, (p) => {
    let hh: number | null = def.sized && h !== null ? Math.max(def.minH, Math.min(MAX_H, Math.round(h))) : def.defH;
    if (hh !== null && def.list && !def.ownShape && hh === defaultRows(p)) hh = def.defH;
    return { ...p, w, h: hh };
  });
}

export function setOption(layout: HomeLayout, id: HomeWidgetId, key: string, on: boolean): HomeLayout {
  const o = widgetDef(id).options.find((x) => x.key === key);
  if (!o) return layout;
  return edit(layout, id, (p) => {
    const opts = { ...p.opts };
    if (on === o.on) delete opts[key]; else opts[key] = on ? "1" : "0";
    return { ...p, opts };
  });
}

/** A content choice (sort, forum, source). An unknown value changes nothing; the default stores
 *  nothing. */
export function setChoice(layout: HomeLayout, id: HomeWidgetId, key: string, v: string): HomeLayout {
  const def = widgetDef(id);
  if (!def.choices.some((c) => c.key === key)) return layout;
  return edit(layout, id, (p) => {
    const opts = { ...p.opts };
    readChoice(def, opts, key, v);
    return { ...p, opts };
  });
}

export function hideWidget(layout: HomeLayout, id: HomeWidgetId): HomeLayout {
  return edit(layout, id, (p) => ({ ...p, hidden: true }));
}

export function setFolded(layout: HomeLayout, id: HomeWidgetId, folded: boolean): HomeLayout {
  return edit(layout, id, (p) => ({ ...p, folded }));
}

/** Out of the tray: shown again, placed after the last widget `shown` shows. */
export function addWidget(layout: HomeLayout, id: HomeWidgetId, shown: (id: HomeWidgetId) => boolean): HomeLayout {
  const p = layout.find((x) => x.id === id);
  if (!p) return layout;
  if (!p.hidden) return layout;
  const rest = layout.filter((x) => x.id !== id);
  let at = 0;
  rest.forEach((x, i) => { if (!x.hidden && shown(x.id)) at = i + 1; });
  return [...rest.slice(0, at), { ...p, hidden: false }, ...rest.slice(at)];
}

/** Drop `id` before or after `target`. Moving never changes a size. */
export function moveTo(layout: HomeLayout, id: HomeWidgetId, target: HomeWidgetId, side: "before" | "after"): HomeLayout {
  if (id === target) return layout;
  const p = layout.find((x) => x.id === id);
  if (!p || !layout.some((x) => x.id === target)) return layout;
  const rest = layout.filter((x) => x.id !== id);
  const at = rest.findIndex((x) => x.id === target) + (side === "after" ? 1 : 0);
  return [...rest.slice(0, at), p, ...rest.slice(at)];
}

/** One step earlier (-1) or later (+1) among the cards on screen — a hidden or unavailable widget
 *  between two is stepped over, never "moved past" invisibly. */
export function moveBy(layout: HomeLayout, id: HomeWidgetId, delta: -1 | 1, shown: (id: HomeWidgetId) => boolean): HomeLayout {
  const seq = flowOf(layout, shown).map((p) => p.id);
  const i = seq.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= seq.length) return layout;
  return moveTo(layout, id, seq[j]!, delta < 0 ? "before" : "after");
}

/** Where `id` sits among the widgets on screen, 1-based, and how many there are — for the words a
 *  screen reader hears after a move. */
export function positionOf(layout: HomeLayout, id: HomeWidgetId, shown: (id: HomeWidgetId) => boolean): { at: number; of: number } {
  const seq = flowOf(layout, shown).map((p) => p.id);
  return { at: seq.indexOf(id) + 1, of: seq.length };
}

/** To the first (Home) or last (End) place among the cards on screen. */
export function moveToEnd(l: HomeLayout, id: HomeWidgetId, where: "first" | "last", shown: (id: HomeWidgetId) => boolean): HomeLayout {
  const seq = flowOf(l, shown).filter((p) => p.id !== id).map((p) => p.id);
  if (!seq.length) return l;
  return where === "first" ? moveTo(l, id, seq[0]!, "before") : moveTo(l, id, seq[seq.length - 1]!, "after");
}

