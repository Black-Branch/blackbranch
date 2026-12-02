// web/app/components/chrome/Rail.tsx
"use client";

// Rail — sections go vertical when there are more than ~6 of them (past 7, use a
// sidebar). Same hook, vertical
// orientation, so ArrowUp / ArrowDown move and the horizontal arrows are left
// alone. The host lays it out with `RailLayout` (rail | content).
//
// activation: "manual" — Rail's panels can be expensive to select, not just to
// show (each fetches on mount), so arrowing down the list must move focus
// without firing a request per item before the viewer lands on the one they
// want. Enter/Space selects the focused item; a click still selects too.
//
// Groups and one level of nesting: an item's `group` draws a heading above the
// first item of that group; `depth: 1` indents it under the one before.
// `fold`: each group heading becomes a button that opens
// and closes its group, and a nested item shows only while its parent or a sibling is selected
// (lib/chrome/railFold.ts). Folded items are not rendered, so they leave the tab sequence too.
// `foldKey` remembers the open groups (localStorage); `expandAll` (a search is on) opens all.
// A group's places sit in FoldRegion (Fold.tsx), so a heading opens and closes them with the same
// motion as every other fold. The region mounts on first open (lazy) and then stays: a closed one
// is inert (out of the tab order and the accessibility tree) and its places are stand-ins outside
// the tab list, so arrow keys still move only over the places shown.

import { Fragment, useId, useMemo, useState } from "react";
import { useTabList, type TabItem } from "@/app/lib/chrome/useTabList";
import { openGroups, visibleRailItems, hasChildren } from "@/app/lib/chrome/railFold";
import { useLocalStorageString } from "@/app/lib/useClientState";
import { FoldRegion } from "./Fold";

export type RailProps<K extends string> = {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  /** Groups open and close; nested items fold under their parent. */
  fold?: boolean;
  /** Where the open groups are remembered (with `fold`). */
  foldKey?: string;
  /** Show every item (a search is filtering the list). */
  expandAll?: boolean;
};

type RailTabProps = Partial<ReturnType<ReturnType<typeof useTabList>["tabProps"]>>;

/** A closed group's place while its region closes: drawn, but not in the tab list (the region is inert). */
const STAND_IN: RailTabProps = { role: "tab", type: "button", "aria-selected": false, tabIndex: -1 };

function RailTab<K extends string>({ t, props, parent }: { t: TabItem<K>; props: RailTabProps; parent: boolean }) {
  return (
    <button {...props} className="chrome-tab" title={t.group ? `${t.group} · ${t.label}` : t.label}
      data-depth={t.depth ? String(t.depth) : undefined} data-parent={parent ? "" : undefined}>
      {t.icon && <span className="chrome-rail-icon" aria-hidden="true">{t.icon}</span>}
      <span className="chrome-tab-label" data-l={t.label}><span>{t.label}</span></span>
      {!!t.count && t.count > 0 && (
        <span className="chrome-rail-count" data-count={t.count}>
          <span aria-hidden="true">{t.count > 99 ? "99+" : t.count}</span>
          <span className="sr-only">, {t.count} waiting</span>
        </span>
      )}
      {parent &&<span className="chrome-rail-sub" aria-hidden="true">›</span>}
    </button>
  );
}

export function Rail<K extends string>({ items, value, onChange, label, fold = false, foldKey, expandAll = false }: RailProps<K>) {
  // Remembered open groups: read hydration-safe (the server renders none open but the selected one).
  const [raw, setRaw] = useLocalStorageString(foldKey ?? "bb_rail_fold");
  const [local, setLocal] = useState<string[]>([]);
  const stored = useMemo<string[]>(() => {
    if (!foldKey) return local;
    try { const v: unknown = JSON.parse(raw ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; }
    catch { return []; }
  }, [foldKey, raw, local]);
  const open = openGroups(items, value, stored, expandAll);
  const shown = fold ? visibleRailItems(items, value, open, expandAll) : [...items];
  const { listProps, tabProps } = useTabList({
    items: shown, value, onChange, label, orientation: "vertical", activation: "manual",
  });
  const toggle = (g: string) => {
    const next = open.has(g) ? stored.filter((x) => x !== g) : [...stored, g];
    if (foldKey) setRaw(JSON.stringify(next));
    else setLocal(next);
  };
  // Every group's heading, even a folded one's (it is how the group opens again).
  const groups = fold ? [...new Set(items.map((t) => t.group).filter((g): g is string => !!g))] : [];
  const baseId = useId();
  // A closed group's places as they would show once open — what its region holds while it closes.
  const placesOf = (g: string) => (open.has(g) ? shown : visibleRailItems(items, value, new Set([...open, g]), expandAll))
    .filter((t) => t.group === g);
  return (
    <div {...listProps} className="chrome-rail" data-fold={fold ? "" : undefined}>
      {fold
        ? groups.map((g, gi) => {
          const isOpen = open.has(g);
          const headId = `${baseId}-g${gi}`;
          const regionId = `${baseId}-r${gi}`;
          return (
            <Fragment key={g}>
              <button type="button" id={headId} className="chrome-rail-group chrome-rail-group-toggle" aria-expanded={isOpen}
                aria-controls={regionId} data-first={gi === 0 ? "" : undefined} onClick={() => toggle(g)}>
                <span>{g}</span><span aria-hidden="true" className="chrome-rail-caret">{isOpen ? "▾" : "▸"}</span>
              </button>
              <FoldRegion open={isOpen} id={regionId} labelledBy={headId} lazy>
                {placesOf(g).map((t) => {
                  const i = shown.indexOf(t);
                  return <RailTab key={t.key} t={t} props={i >= 0 ? tabProps(i) : STAND_IN} parent={hasChildren(items, t.key)} />;
                })}
              </FoldRegion>
            </Fragment>
          );
        })
        : shown.map((t, i) => (
          <Fragment key={t.key}>
            {/* A group's heading: presentation only — the tabs keep their own names, and the
                heading sits outside the tab sequence (aria-hidden, no tab stop). */}
            {t.group && t.group !== shown[i - 1]?.group && (
              <div className="chrome-rail-group" aria-hidden="true" data-first={i === 0 ? "" : undefined}>{t.group}</div>
            )}
            <RailTab t={t} props={tabProps(i)} parent={false} />
          </Fragment>
        ))}
    </div>
  );
}
