"use client";

import { useState, useRef, useCallback, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useOutsideClick } from "@/app/lib/useOutsideClick";
import { keepFocus } from "@/app/lib/keepFocus";
import { clampIntoSpan, visibleViewport } from "@/app/lib/visibleViewport";
import PointsIcon from "@/app/components/PointsIcon";
import { stickerAtLargest, stickerBoostMax } from "@/app/lib/coins";
import { currencyName } from "@/app/lib/currency";
import { useItemPrice } from "@/app/lib/useStorePrices";
import { HttpError } from "@/app/lib/http";

// ─── Sticker boost popover ─────────────────────────────────────────────────
// Anchored fixed-position confirm, same portal + outside-click pattern as
// ContextMenu above. The stepper offers at most the growth the sticker has left
// (stickerBoostMax: the route refuses more). At its largest the control says
// "Max" and offers the re-post alone, at the floor (task 109).

export function StickerBoostPopover({
  x, y, cumulative, onConfirm, onClose,
}: {
  x: number; y: number;
  /** The points on this sticker so far (its boostCoins). */
  cumulative: number;
  onConfirm: (amount: number) => Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The floor is also the stepper's increment, and it comes from the table —
  // there is no constant to fall back on, because a stepper seeded at a guessed
  // floor would offer a boost the server then rejects as bad_amount.
  //
  // The chosen amount is DERIVED rather than seeded by an effect: `chosen` is
  // null until the viewer touches the stepper, so the displayed amount tracks
  // the floor until then and cannot be left stale at a price that has moved.
  const step = useItemPrice("sticker_boost");
  const [chosen, setChosen] = useState<number | null>(null);
  // The sticker's total: this copy (`cumulative`, what the last broadcast said) can be older than the
  // server's, which a past_max answer carries. The larger is used: it offers the smaller limit, so the
  // control never offers an amount the server refuses (a total goes down only when a boost whose
  // delivery failed is refunded, task 113; the next answer or broadcast brings the control up to date).
  const [serverTotal, setServerTotal] = useState(0);
  // A newer total for this sticker (a broadcast, or a refunded boost's stickerTotal frame, task 113b)
  // replaces the answer's: kept, a refund would leave the control offering less than the sticker can
  // still take. (React's "adjust state when a prop changes", during render, not in an effect.)
  const [seenCumulative, setSeenCumulative] = useState(cumulative);
  if (seenCumulative !== cumulative) {
    setSeenCumulative(cumulative);
    setServerTotal(0);
  }
  const total = Math.max(cumulative, serverTotal);
  const max = step === null ? null : stickerBoostMax(total, step);
  const atLargest = stickerAtLargest(total);
  // After a past_max answer: the label that says what is still possible.
  const [refused, setRefused] = useState(false);
  // Clamped at render too: the sticker can grow (another viewer's boost) while this is open.
  const amount = step === null || max === null ? null : Math.min(chosen ?? step, max);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useOutsideClick(ref, onClose, { escape: true });

  const popW = 220;
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  // Measured, not a GUESSED height against the LAYOUT viewport: a guess is
  // wrong the moment an error line appears, and the layout viewport is wrong
  // while the soft keyboard stays up — a boost tapped on a low sticker would be
  // clamped into the keyboard's strip and hidden behind it. Measured like
  // ContextMenu, and against the region that is actually visible. Re-measures
  // every render for the same reason ContextMenu does (the error line changes
  // the height); the equality guard is what stops the update loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- no dep array ON PURPOSE (see above): the error line changes the popover's height without x/y changing, so the [x, y] the rule suggests would miss the re-measure. The setPos equality guard, not the dep list, is what stops the update loop
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vp = visibleViewport();
    const r = el.getBoundingClientRect();
    const left = clampIntoSpan(x, r.width, vp.left, vp.width);
    const top = clampIntoSpan(y, r.height, vp.top, vp.height);
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }));
  });

  const confirm = useCallback(async () => {
    setBusy(true);
    setError(null);
    setRefused(false);
    try {
      if (amount === null) return;
      await onConfirm(amount);
      onClose();
    } catch (e) {
      // postJsonOrThrow surfaces the server's { error } CODE as the message —
      // translate the two boost codes; anything else is already a sentence.
      // unconfirmed ≠ failed: the boost may have landed and was NOT
      // refunded — "nothing was charged" would be a lie there
      // (chatEventDelivery.ts).
      const raw = e instanceof Error ? e.message : "";
      const body = e instanceof HttpError ? (e.body as { cumulative?: unknown; retryAfterSeconds?: unknown } | null) : null;
      setBusy(false);
      // past_max: nothing was charged, the amount was only past what the sticker can still grow. The
      // control takes the sticker's real total from the answer, and its amounts follow (or Max).
      if (raw === "past_max" && typeof body?.cumulative === "number") {
        const c = body.cumulative;
        setServerTotal((t) => Math.max(t, c));
        setRefused(true);
        return;
      }
      const wait = typeof body?.retryAfterSeconds === "number" ? body.retryAfterSeconds : null;
      setError(
        raw === "boost_unconfirmed"
          ? "Couldn't confirm that went through — if the boost never appeared, ask a mod for a refund."
          : raw === "boost_failed" || raw === "past_max"
            ? "Boost failed — nothing was charged."
            : raw === "throttled"
              ? `Wait ${wait ?? 5} seconds`
              : raw || "Boost failed");
    }
  }, [amount, onConfirm, onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      // A React child of the row even though it portals: a click on its
      // padding bubbles to the row, and the owner's row click picks the
      // highlight (chatSpotlight.ts) — this marks it as a panel, not the row.
      data-chat-panel=""
      className="fixed z-(--z-menu) glass rounded-lg p-3 text-sm text-body"
      style={{ left: pos.left, top: pos.top, width: popW }}
    >
      {atLargest ? (
        <div className="flex items-center justify-center mb-2 font-medium text-secondary">Max</div>
      ) : (
      <div className="flex items-center justify-between gap-2 mb-2">
        <button
          type="button"
          className="w-7 h-7 rounded bg-surface-2 hover:bg-surface-3 disabled:opacity-40 transition-colors"
          disabled={busy || step === null || amount === null || amount <= step}
          onClick={() => { if (step !== null && amount !== null) setChosen(Math.max(step, amount - step)); }}
          onMouseDown={keepFocus}
        >
          −
        </button>
        <span className="flex items-center gap-1 font-medium">
          <PointsIcon /> {amount ?? "\u2014"}
        </span>
        <button
          type="button"
          className="w-7 h-7 rounded bg-surface-2 hover:bg-surface-3 disabled:opacity-40 transition-colors"
          disabled={busy || step === null || amount === null || max === null || amount >= max}
          onClick={() => { if (step !== null && amount !== null && max !== null) setChosen(Math.min(max, amount + step)); }}
          onMouseDown={keepFocus}
        >
          +
        </button>
      </div>
      )}
      {refused && !atLargest && max !== null && <div className="text-secondary text-xs mb-2">{`Up to ${max} ${currencyName(max)}`}</div>}
      {error && <div role="alert" className="text-red-300 text-xs mb-2">{error}</div>}
      <button
        type="button"
        disabled={busy || amount === null}
        onClick={confirm}
        onMouseDown={keepFocus}
        className="w-full py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 disabled:opacity-50 transition-colors text-strong font-medium"
      >
        {amount === null ? "Loading price\u2026" : `${atLargest ? "Re-post" : "Boost"} for ${amount} ${currencyName(amount)}`}
      </button>
    </div>,
    document.body
  );
}
