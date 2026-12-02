"use client";
// Home's cards in motion (task 98). Every change of the arrangement — a drop, a menu move, a key,
// Hide, Add, Reset, a fold, entering or leaving Edit layout, and a pane that got narrower or
// wider (the splitter, the chat or the player folding, a phone turned) — is ONE layout, then each
// card that moved glides from where it was drawn to where it now is (FLIP: measure before and
// after the one layout, invert with `translate`, ease to zero). Only `translate` and `opacity`
// animate: compositor properties, never a layout property and never an inherited custom property
// (project memory: the motion research; a layout transition beside a transform is a desync a rAF
// trace cannot see). The site's motion tokens give the durations (--anim-default for a move and
// an enter, --anim-fast for an exit: an exit is shorter); the curves split the published way —
// a move is symmetric (eases in and out alike: a card leaves its place as gently as it arrives),
// an enter decelerates (M3 emphasized-decelerate), an exit accelerates (M3 emphasized-accelerate). prefers-reduced-motion or Low power →
// instant (the layout still changes; nothing glides).
//
// The positions are kept as LAYOUT positions relative to the cards' root (a scroll moves the root
// and the cards alike). A move that starts while another is still running starts from where the
// card is drawn at that moment (its layout before + the running translate), so a second change
// mid-glide never jumps. A pane-width change animates only when a card changed its line — a
// splitter drag that merely widens every card is followed frame by frame by the browser itself.

import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from "react";

const MOVE_EASE = "cubic-bezier(0.45, 0, 0.55, 1)";
export const ENTER_EASE = "cubic-bezier(0.05, 0.7, 0.1, 1)";
const EXIT_EASE = "cubic-bezier(0.3, 0, 0.8, 0.15)";

/** A duration token from the page (globals.css --anim-*), in ms; `fallback` where none is set. */
export function tokenMs(name: string, fallback: number): number {
  if (typeof document === "undefined") return fallback;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = raw.match(/^(\d+(?:\.\d+)?)(ms|s)$/);
  return m ? Number(m[1]) * (m[2] === "s" ? 1000 : 1) : fallback;
}

/** Motion is off: the operating system asks for reduced motion, or the site's Low power is on. */
export function motionOff(): boolean {
  if (typeof window === "undefined") return true;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return true;
  try {
    // settingsRegistry lowPower (ls chatStyle_lowPower, "1" = on) — read raw so this module stays
    // free of the registry's import graph.
    return window.localStorage.getItem("chatStyle_lowPower") === "1";
  } catch {
    return false;
  }
}

/** motionOff() as React state, for the CSS transitions a component draws (the lift's scale, the fold
 *  caret's turn): the same switch as the glides — reduced motion OR Low power (review 8: Low power
 *  left those two on). The server and hydration read "on" (no window); a change re-renders. */
export function useMotionOff(): boolean {
  return useSyncExternalStore(subscribeMotion, motionOff, () => false);
}
function subscribeMotion(cb: () => void): () => void {
  const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  mq?.addEventListener?.("change", cb);
  window.addEventListener("bb:setting", cb);
  // The account's settings arriving (SettingsHydrator) is how a Low power set on another device
  // reaches this one (second review 3).
  window.addEventListener("bb:settings-hydrated", cb);
  window.addEventListener("storage", cb);
  return () => {
    mq?.removeEventListener?.("change", cb);
    window.removeEventListener("bb:setting", cb);
    window.removeEventListener("bb:settings-hydrated", cb);
    window.removeEventListener("storage", cb);
  };
}

type Pos = { x: number; y: number; line: number };

/** The `translate` a card is drawn with right now (a running glide, or a drag's follow), in px. */
function drawnTranslate(el: HTMLElement): { x: number; y: number } {
  const t = window.getComputedStyle(el).translate;
  if (!t || t === "none") return { x: 0, y: 0 };
  const [x = "0", y = "0"] = t.split(/\s+/);
  return { x: parseFloat(x) || 0, y: parseFloat(y) || 0 };
}

/** One card's layout box relative to `base` (the root's rect): where it sits with no `translate`
 *  and no `scale`. A scale is about the center, so the center minus half the layout size
 *  (offsetWidth/Height ignore transforms) is the unscaled corner — a carried card's 1.02 lift
 *  never counts as layout (review 6: counted, it put the grabbed point 3.6 px off the pointer). */
export function boxOf(el: HTMLElement, base: { left: number; top: number }, t = drawnTranslate(el)): { x: number; y: number; w: number; h: number } {
  const r = el.getBoundingClientRect();
  const w = el.offsetWidth || r.width, h = el.offsetHeight || r.height;
  return { x: r.left + r.width / 2 - w / 2 - base.left - t.x, y: r.top + r.height / 2 - h / 2 - base.top - t.y, w, h };
}

/** Every card's layout position relative to the root, and which line of the flow it is on. One
 *  read of each card; called once per change of the arrangement, never per pointer move. */
export function layoutOf(root: HTMLElement): Map<string, Pos & { el: HTMLElement; w: number; h: number }> {
  const out = new Map<string, Pos & { el: HTMLElement; w: number; h: number }>();
  const base = root.getBoundingClientRect();
  const tops: number[] = [];
  const cards = [...root.querySelectorAll<HTMLElement>("[data-widget]")];
  for (const el of cards) {
    const { x, y, w, h } = boxOf(el, base);
    let line = tops.findIndex((v) => Math.abs(v - y) < 1);
    if (line < 0) { tops.push(y); line = tops.length - 1; }
    out.set(el.dataset.widget!, { x, y, line, el, w, h });
  }
  return out;
}

/**
 * The cards under `rootRef` glide whenever their arrangement changes. Call `request()` before a
 * change the person made (the next commit animates); a pane-width change that moves a card to
 * another line animates on its own. `skip` names a card that is not glided (the one a finger is
 * carrying — it follows the pointer instead).
 */
export function useCardMotion(rootRef: RefObject<HTMLElement | null>, skip: RefObject<string | null>) {
  const last = useRef<Map<string, Pos>>(new Map());
  const pending = useRef(false);
  const tokenRef = useRef(0);
  const running = useRef<Map<string, Animation>>(new Map());

  const play = useCallback((root: HTMLElement, all: boolean) => {
    const now = layoutOf(root);
    const before = last.current;
    const instant = motionOff();
    const moveMs = tokenMs("--anim-default", 200);
    for (const [id, p] of now) {
      const was = before.get(id);
      if (id === skip.current) continue;
      if (!was) {
        // A card that was not drawn before enters: it fades in where it lands.
        if (all && before.size && !instant && typeof p.el.animate === "function") {
          p.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: moveMs, easing: ENTER_EASE });
        }
        continue;
      }
      if (typeof p.el.animate !== "function") continue;
      const cur = drawnTranslate(p.el);
      const running0 = running.current.get(id);
      const dx = was.x + (running0 ? cur.x : 0) - p.x;
      const dy = was.y + (running0 ? cur.y : 0) - p.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      running0?.cancel();
      if (instant) { running.current.delete(id); continue; }
      const a = p.el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }], { duration: moveMs, easing: MOVE_EASE });
      running.current.set(id, a);
      a.onfinish = () => { if (running.current.get(id) === a) running.current.delete(id); };
      a.oncancel = a.onfinish;
    }
    last.current = new Map([...now].map(([id, p]) => [id, { x: p.x, y: p.y, line: p.line }]));
  }, [skip]);

  // After a commit that a request announced: glide. Any other commit reads nothing (a 60 s data
  // poll costs no layout read; review 5) — the positions "before" are taken by request() itself,
  // in the event handler, while the page still shows them.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !pending.current) return;
    pending.current = false;
    tokenRef.current++;
    play(root, true);
  });

  // The pane's width (or a card's height) changed without a commit: glide only when a card moved
  // to another line, or Home's grid changed its column count (task 102: a card can move sideways
  // on the same line then). A ResizeObserver runs after layout and before paint, so the first frame
  // is already the inverted one. Between steps the cards only stretch: nothing glides.
  const colsAt = useRef<string | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const grid = root.querySelector<HTMLElement>("[data-home-grid]");
    const colsOf = () => (grid ? window.getComputedStyle(grid).getPropertyValue("--home-cols").trim() : "");
    colsAt.current = colsOf();
    const ro = new ResizeObserver(() => {
      const now = layoutOf(root);
      const cols = colsOf();
      const stepped = cols !== colsAt.current;
      colsAt.current = cols;
      const jumped = stepped || [...now].some(([id, p]) => { const w = last.current.get(id); return !!w && w.line !== p.line; });
      if (jumped) play(root, false);
      else last.current = new Map([...now].map(([id, p]) => [id, { x: p.x, y: p.y, line: p.line }]));
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [rootRef, play]);

  // A request whose change never commits (an edit that changed nothing: React bails out) must not
  // leave its old "before" waiting for some later, unrelated commit to glide from.
  const arm = useCallback(() => {
    pending.current = true;
    const t = ++tokenRef.current;
    window.setTimeout(() => { if (tokenRef.current === t) pending.current = false; }, 100);
  }, []);
  const snapshot = useCallback(() => {
    const root = rootRef.current;
    if (root) last.current = new Map([...layoutOf(root)].map(([id, p]) => [id, { x: p.x, y: p.y, line: p.line }]));
  }, [rootRef]);
  /** The next commit changes the arrangement: take the positions now (before it), glide after. A
   *  second request before that commit takes nothing new (the page has not changed since). */
  const request = useCallback(() => {
    if (pending.current) return;
    snapshot();
    arm();
  }, [snapshot, arm]);
  /** A carried card was let go (dropped, or put back by Escape or a stolen touch) where it is
   *  drawn now — `x`,`y` relative to the root: the next commit glides it from there into its
   *  place. */
  const settle = useCallback((id: string, x: number, y: number) => {
    if (!pending.current) snapshot();
    last.current.set(id, { x, y, line: -1 });
    arm();
  }, [snapshot, arm]);
  // One identity for the page's life: the gesture's own listeners depend on it (review 5: a fresh
  // object each render re-added the Escape and touchcancel listeners on every commit).
  return useMemo(() => ({ request, settle }), [request, settle]);
}

/** A card leaves (Hide, or its body folds away): fade it out, short and accelerating, then run
 *  `then` (the change itself). Instant when motion is off. */
export function exitThen(el: Element | null | undefined, then: () => void): void {
  if (!el || motionOff() || typeof (el as HTMLElement).animate !== "function") { then(); return; }
  const a = (el as HTMLElement).animate([{ opacity: 1 }, { opacity: 0 }], { duration: tokenMs("--anim-fast", 150), easing: EXIT_EASE, fill: "forwards" });
  // The change lands on React's next commit; the fade is dropped a frame after that, so the card
  // never shows again in between (or stays see-through when it is drawn again later).
  const later = (f: () => void) => (typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(f) : window.setTimeout(f, 16));
  a.onfinish = () => { then(); later(() => later(() => a.cancel())); };
}
