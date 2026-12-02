// Dragging a tab between tab rows (Sections with `arrange`). The model of a
// drag a browser's tab strip uses: the dragged tab stays where it is (dimmed),
// a small label follows the pointer, and the row under the pointer shows a
// 2 px DROP MARKER at the gap the tab would land in (Firefox's
// `.tab-drop-indicator`); nothing reflows until the drop. Every per-move write
// is a `transform` on the label or the marker, never layout.
//
// Rows register as drop ZONES by name. A drag asks the zone under the pointer
// whether it accepts the tab (the host's rule: the chat pair stays in the side
// panel on a computer), and the drop goes to that zone's host, which owns the
// one layout both rows read — so a move between rows is one write.

/** How many of the tabs (their horizontal midpoints, in row order) lie left of `x`: the gap index a drop lands in. */
function insertionIndex(mids: readonly number[], x: number): number {
  let n = 0;
  for (const m of mids) if (m < x) n++;
  return n;
}

/** The marker's x inside its row for gap `i`: the left edge of tab `i`, or the right edge of the last tab (0 for an empty row). */
function markerX(spans: readonly { x: number; w: number }[], i: number): number {
  if (spans.length === 0) return 0;
  const at = spans[i];
  if (at) return at.x;
  const last = spans[spans.length - 1]!;
  return last.x + last.w;
}

export type DropZone = {
  /** The row's outer element (holds the marker, carries `data-drop` while targeted). */
  wrap: HTMLElement;
  /** The scrolling list the tabs sit in. */
  list: HTMLElement;
  marker: HTMLElement;
  accepts: (key: string, from: string) => boolean;
  /** `index` is the gap among the row's drawn tabs. */
  drop: (key: string, from: string, index: number) => void;
};

const zones = new Map<string, DropZone>();

export function registerDropZone(name: string, zone: DropZone): () => void {
  zones.set(name, zone);
  return () => { if (zones.get(name) === zone) zones.delete(name); };
}

/** Edge band (px) where a drag scrolls an overflowing row, and the step per move. */
const EDGE_SCROLL_PX = 24;
const EDGE_SCROLL_STEP = 8;

type Target = { name: string; zone: DropZone; index: number };

function tabsOf(list: HTMLElement): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>(".chrome-sections-tabs > .chrome-tab"));
}

export type TabDragSession = {
  move: (x: number, y: number) => void;
  /** Drop where the pointer is. Returns whether a zone took it. */
  end: (x: number, y: number) => boolean;
  cancel: () => void;
};

/** Start a drag of `key` out of zone `from`. The caller feeds it pointer positions. */
export function startTabDrag(key: string, from: string, label: string, source: HTMLElement, x: number, y: number): TabDragSession {
  const ghost = document.createElement("div");
  ghost.className = "chrome-tab-ghost";
  ghost.textContent = label;
  ghost.setAttribute("aria-hidden", "true");
  document.body.appendChild(ghost);
  source.dataset.lifted = "";
  let current: Target | null = null;

  const clear = () => {
    if (current) delete current.zone.wrap.dataset.drop;
    current = null;
  };

  const find = (px: number, py: number): Target | null => {
    const hit = document.elementFromPoint(px, py)?.closest<HTMLElement>("[data-tab-zone]");
    const name = hit?.dataset.tabZone;
    const zone = name ? zones.get(name) : undefined;
    if (!name || !zone || !zone.accepts(key, from)) return null;
    const wrapLeft = zone.wrap.getBoundingClientRect().left;
    const spans = tabsOf(zone.list).map((t) => { const r = t.getBoundingClientRect(); return { x: r.left - wrapLeft, w: r.width }; });
    const index = insertionIndex(spans.map((s) => s.x + s.w / 2), px - wrapLeft);
    zone.marker.style.transform = `translateX(${markerX(spans, index)}px)`;
    return { name, zone, index };
  };

  const move = (px: number, py: number) => {
    ghost.style.transform = `translate(${px + 12}px, ${py + 12}px)`;
    const next = find(px, py);
    if (current && (!next || next.name !== current.name)) clear();
    if (next) {
      next.zone.wrap.dataset.drop = "";
      const r = next.zone.list.getBoundingClientRect();
      if (px < r.left + EDGE_SCROLL_PX) next.zone.list.scrollLeft -= EDGE_SCROLL_STEP;
      else if (px > r.right - EDGE_SCROLL_PX) next.zone.list.scrollLeft += EDGE_SCROLL_STEP;
    }
    current = next;
  };

  const finish = () => {
    clear();
    ghost.remove();
    delete source.dataset.lifted;
  };

  move(x, y);
  return {
    move,
    end: (px, py) => {
      const target = find(px, py);
      finish();
      if (!target) return false;
      target.zone.drop(key, from, target.index);
      return true;
    },
    cancel: finish,
  };
}
