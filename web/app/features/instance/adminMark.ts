// Brings a found setting (its row, `li[data-key]`) or card (`[data-card]`) into view and marks it
// so the eye lands on it: a folded card opens, the element scrolls to the middle of its scroller,
// takes focus WITHOUT a second scroll (so Tab carries on into its own controls, and a screen reader
// reads where it is), and an accent ring fades out by itself. Nothing is restyled: the ring is an
// animation on the element, and the attribute that says "marked" is removed when it ends.

/** How long the mark takes to fade. */
const MARK_MS = 2600;

export type MarkFound = { el: HTMLElement; row: boolean };

/** The element to mark inside `root`: the setting's row when it is on screen, else its card. */
export function findMarkTarget(root: ParentNode, key: string | null, card: string | null): MarkFound | null {
  const esc = (s: string) => s.replace(/["\\]/g, "\\$&");
  const row = key ? root.querySelector<HTMLElement>(`[data-key="${esc(key)}"]`) : null;
  if (row) return { el: row, row: true };
  const c = card ? root.querySelector<HTMLElement>(`[data-card="${esc(card)}"]`) : null;
  return c ? { el: c, row: false } : null;
}

/** Marks the element: open its folded card, scroll it into view, focus it, fade a ring. */
export function markElement(el: HTMLElement, win: Window = window): void {
  // The card itself, or the folded card the row sits in (`closest` includes the element).
  const fold = el.closest<HTMLDetailsElement>("details[data-folded-card]");
  if (fold && !fold.open) fold.open = true;
  const still = win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  // A row comes to the middle; a card taller than most of the screen comes to the top, its title
  // clear of the phone's place picker (measured 56 px at 390), so its heading and ring are seen.
  const tall = el.getBoundingClientRect().height > win.innerHeight * 0.6;
  el.style.scrollMarginTop = "5rem";
  el.scrollIntoView?.({ block: tall ? "start" : "center", behavior: still ? "auto" : "smooth" });
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
  el.setAttribute("data-marked", "");
  const accent = win.getComputedStyle(win.document.documentElement).getPropertyValue("--accent").trim() || "currentColor";
  const anim = el.animate?.(
    [{ boxShadow: `0 0 0 2px ${accent}`, offset: 0 }, { boxShadow: `0 0 0 2px ${accent}`, offset: 0.55 }, { boxShadow: "0 0 0 2px transparent", offset: 1 }],
    { duration: MARK_MS, easing: "ease-in" },
  );
  const clear = () => { el.removeAttribute("data-marked"); el.style.scrollMarginTop = ""; };
  if (anim) anim.onfinish = clear;
  else win.setTimeout(clear, MARK_MS);
}
