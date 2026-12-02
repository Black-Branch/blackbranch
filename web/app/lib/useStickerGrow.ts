"use client";

import { useCallback, useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import { STICKER_BASE_COINS, stickerBoostScale } from "./coins";
import type { ChatMsg } from "./chatMsg";

// How long a re-settled sticker sits at its OLD size before growing to the
// new one — enough of a beat that arrival and growth read as two separate
// steps, not simultaneous.
const STICKER_GROW_DELAY_MS = 200;

// Sticker-boost animation for one chat row: the FLIP slide when a boosted sticker
// reorders to the bottom, plus the delayed grow of the emote itself. Extracted from
// ChatMessage so that 567-line component isn't also carrying three interdependent
// layout effects. Returns the row container ref, the sticker <img> ref, and the
// current render scale for the sticker image. The effect DECLARATION ORDER here is
// load-bearing (FLIP-measure → position-track → grow) — see the notes below.
export function useStickerGrow(msg: ChatMsg) {
  // Sticker boost move: a genuine FLIP slide instead of a fade out/in pair —
  // the row reorders to the bottom in ONE state update (useChatMessages.ts),
  // and this effect makes that instant DOM jump LOOK like continuous motion:
  // measure this row's position, and if `_justMoved` fired this render,
  // compute the delta from where it sat last render, snap a compensating
  // inverse transform on with transitions suppressed (invisible — same
  // pixels, just expressed as a transform now), then a frame later transition
  // that transform back to 0, which the browser animates as a slide from the
  // old position to the new one. The position-tracking write below must run on
  // EVERY render (not just moves) so it's always ready as the "before" reference
  // the next time a move happens — hence two effects in this exact order, not one.
  const rowRef = useRef<HTMLDivElement>(null);
  const prevTopRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el || !msg._justMoved || prevTopRef.current == null) return;
    const delta = prevTopRef.current - el.getBoundingClientRect().top;
    if (Math.abs(delta) < 1) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.style.transition = "none";
    el.style.transform = `translateY(${delta}px)`;
    void el.offsetHeight; // force reflow so the browser commits the snap before animating
    const raf = requestAnimationFrame(() => {
      el.style.transition = `transform var(--anim-default) var(--anim-ease)`;
      el.style.transform = "translateY(0)";
    });
    const onEnd = (e: TransitionEvent) => {
      if (e.propertyName !== "transform") return;
      el.style.transition = "";
      el.style.transform = "";
    };
    el.addEventListener("transitionend", onEnd);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("transitionend", onEnd);
    };
  }, [msg._justMoved, msg._prevBoostCoins]);
  useLayoutEffect(() => {
    if (rowRef.current) prevTopRef.current = rowRef.current.getBoundingClientRect().top;
  });

  // Sticker boost grow: once the row has settled at its final position (no
  // move needed, or the move/collapse above already finished), the emote
  // itself grows from its PRE-boost size to the new one as a distinct second
  // step — never simultaneously with arrival. The "rest at the old size"
  // value is pure-derived from props during render (no effect needed for
  // that part); the effect below only handles the DELAYED half — clearing
  // the transition-suppression and setting the real target a beat later so
  // `.sticker-grow`'s CSS transition animates the growth, which genuinely
  // does need to happen after a timeout, not during render.
  const stickerImgRef = useRef<HTMLImageElement>(null);
  // The grown size is held WITH the total it was grown for (task 113b): it counts only while that is
  // still the message's total. A later total that did not grow it (a refunded boost's stickerTotal
  // frame, a reconnect's corrected copy) is drawn from the props, so the picture follows it down. A new
  // boost forgets it as its grow starts (below): whatever totals come back, every boost rests at its
  // own starting size first, then grows.
  const [grown, setGrown] = useState<{ coins: number; scale: number } | null>(null);
  // Which boost this row is showing ("from>to"; null with none in progress). A new one forgets the
  // grown size during render (React's "adjust state when a prop changes"), before anything is drawn.
  const boostKey = msg._prevBoostCoins != null ? `${msg._prevBoostCoins}>${msg.boostCoins ?? STICKER_BASE_COINS}` : null;
  const [seenBoost, setSeenBoost] = useState<string | null>(boostKey);
  if (seenBoost !== boostKey) {
    setSeenBoost(boostKey);
    if (boostKey !== null) setGrown(null);
  }
  useLayoutEffect(() => {
    if (msg._prevBoostCoins == null) return;
    if (stickerImgRef.current) stickerImgRef.current.style.transition = "none";
    const t = setTimeout(() => {
      if (stickerImgRef.current) stickerImgRef.current.style.transition = "";
      const coins = msg.boostCoins ?? STICKER_BASE_COINS;
      setGrown({ coins, scale: stickerBoostScale(coins) });
    }, STICKER_GROW_DELAY_MS);
    return () => clearTimeout(t);
    // `boostCoins` is listed even though `_prevBoostCoins` is the arrival edge:
    // both writers stamp them in the SAME state update (useChatMessages.ts,
    // ChatOverlay.tsx), so it cannot fire alone — but nothing enforces that
    // coupling, and the failure it would cause is a MISSED grow. A dependency
    // list correct only by coincidence is the exhaustive-deps warning's shape.
  }, [msg.id, msg._prevBoostCoins, msg.boostCoins]);

  // Between boosts the grown size holds steady while it is still this total's; before the first grow,
  // during a new boost's beat at the old size, and after a total that did not grow it, the size is
  // derived from props.
  const coinsNow = msg.boostCoins ?? STICKER_BASE_COINS;
  const growScale = grown !== null && grown.coins === coinsNow ? grown.scale : null;
  const stickerScale = growScale ?? stickerBoostScale(msg._prevBoostCoins ?? coinsNow);

  // The picture's own width ÷ height, once it has loaded: stickerImgSize bounds the sticker by its
  // row's width through it (task 109), keeping the proportions. Re-read on every load (the size
  // ladder and the still frame swap the src).
  const [stickerRatio, setStickerRatio] = useState<number | null>(null);
  const readRatio = useCallback((img: HTMLImageElement) => {
    const r = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : NaN;
    if (Number.isFinite(r) && r > 0) setStickerRatio((p) => (p !== null && Math.abs(p - r) < 1e-3 ? p : r));
  }, []);
  const onStickerLoad = useCallback((e: SyntheticEvent<HTMLImageElement>) => readRatio(e.currentTarget), [readRatio]);
  // A picture that finished loading before the page hydrated fired its load event before React
  // listened: read it from the element itself.
  useLayoutEffect(() => {
    const img = stickerImgRef.current;
    if (img?.complete) readRatio(img);
  }, [msg.emoteUrl, readRatio]);

  return { rowRef, stickerImgRef, stickerScale, stickerRatio, onStickerLoad };
}
