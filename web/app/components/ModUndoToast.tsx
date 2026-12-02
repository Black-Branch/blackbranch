"use client";

// The result of a moderator's last action, in ONE box per action: what was done, which platforms
// it reached (with Retry), what its purge removed, and — for six seconds after a timeout or ban
// applied at once — its Undo. A typed command that met several people shows them here as buttons
// (modPropagation.ts offerChoices). The box stays until dismissed or the next action. One store
// for every host — live chat and the Chat history both mount this, and only the first mounted one
// draws, so a mod with the panel open beside chat never sees two.
// The fill is the opaque panel color, not a translucent surface: the toast floats over chat lines,
// and in the see-through /chat window nothing is behind it but the desktop (task 111). It stays until
// dismissed, so it rides on the bottom bar's live height (Bar.tsx), the way PwaInstallNudge does:
// never over the chat box, however tall the composer grows.

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { pendingUndos, subscribeUndos, runUndo } from "@/app/lib/modUndo";
import { statusLines, subscribeStatusLines, retryLine, continueLine, propagationLine, dismissLine, relabelLine, noteLine } from "@/app/lib/modPropagation";

const EMPTY: readonly never[] = [];
let owner: symbol | null = null;
const ownerSubs = new Set<() => void>();
const ownerChanged = () => { for (const fn of Array.from(ownerSubs)) fn(); };

export default function ModUndoToast() {
  const [me] = useState(() => Symbol("undo-toast"));
  useEffect(() => {
    if (!owner) { owner = me; ownerChanged(); }
    return () => { if (owner === me) { owner = null; ownerChanged(); } };
  }, [me]);
  const mine = useSyncExternalStore((fn) => { ownerSubs.add(fn); return () => { ownerSubs.delete(fn); }; }, () => owner === me, () => false);
  const items = useSyncExternalStore(subscribeUndos, pendingUndos, () => EMPTY);
  // After a ban, timeout or unban: which platforms it reached, one line per action, with Retry;
  // under it, what a ban's purge removed (modPropagation.ts removalLine).
  const lines = useSyncExternalStore(subscribeStatusLines, statusLines, () => EMPTY);
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => setResult(null), 4000);
    return () => clearTimeout(t);
  }, [result]);

  if (!mine || typeof document === "undefined" || (items.length === 0 && lines.length === 0 && !result)) return null;
  const shown = new Set(lines.map((l) => l.id));
  // An Undo whose action's line is gone (dismissed, or replaced) keeps a box of its own.
  const loose = items.filter((u) => u.line === null || !shown.has(u.line));
  const undoButton = (id: number, line: number | null) => (
    <button key={`u${id}`} type="button" className="rounded-md border border-edge px-2 py-0.5 text-xs font-medium text-strong hover:bg-surface-3"
      onClick={() => {
        void runUndo(id).then((r) => {
          // Undone: the line's platforms no longer apply. Refused: the action still stands as it did,
          // so its platforms and their Retry stay, with the refusal said under them.
          if (line !== null && shown.has(line)) { if (r.ok) relabelLine(line, "Undone"); else noteLine(line, r.error); }
          else setResult(r.ok ? "Undone" : r.error);
        });
      }}>
      Undo
    </button>
  );
  const box = "pointer-events-auto flex items-center gap-3 rounded-lg border border-edge bg-panel px-3 py-2 text-sm text-body shadow-lg";
  const dismiss = (id: number) => (
    <button type="button" aria-label="Dismiss" title="Dismiss" className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-3 hover:text-strong"
      onClick={() => dismissLine(id)}>
      ✕
    </button>
  );
  return createPortal(
    <div role="status" aria-live="polite" className="fixed left-1/2 z-(--z-modal) w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 space-y-1.5 pointer-events-none"
      style={{ bottom: "calc(var(--chrome-bottom-live, 0px) + var(--panel-gap, 12px) + var(--frame-width, 2px))" }}>
      {loose.map((u) => (
        <div key={u.id} className={box}>
          <span>{u.label}</span>
          {undoButton(u.id, null)}
        </div>
      ))}
      {lines.map((l) => {
        if (l.choices) {
          // A typed command met several people: one button each, most recently active first.
          return (
            <div key={`p${l.id}`} data-propagation="" className={`${box} !items-start`}>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span data-propagation-text="" className="font-medium text-strong">{l.label}</span>
                {l.choices.map((c) => (
                  <button key={c.id} type="button" className="rounded-md border border-edge px-2 py-1 text-left text-xs text-strong hover:bg-surface-3"
                    onClick={() => l.pick?.(c)}>
                    {c.label}
                  </button>
                ))}
              </div>
              {dismiss(l.id)}
            </div>
          );
        }
        // The result of the last action, in words, until dismissed or the next action replaces it.
        const platforms = l.outcomes === null ? "checking the platforms…" : propagationLine(l.outcomes);
        const retry = !!l.outcomes?.some((o) => o.state === "failed" && o.retryable);
        return (
          <div key={`p${l.id}`} data-propagation="" className={box}>
            <span data-propagation-text="">
              <span className="font-medium text-strong">{l.label}</span>{platforms ? ` · ${platforms}` : ""}
              {l.removal && <span className="block text-xs text-muted">{l.removal}</span>}
              {l.note && <span data-propagation-note="" className="block text-xs text-red-300">{l.note}</span>}
            </span>
            {items.filter((u) => u.line === l.id).map((u) => undoButton(u.id, l.id))}
            {retry && (
              <button type="button" className="rounded-md border border-edge px-2 py-0.5 text-xs font-medium text-strong hover:bg-surface-3"
                onClick={() => { void retryLine(l.id); }}>
                Retry
              </button>
            )}
            {!!l.rest?.length && (
              <button type="button" data-remove-rest="" className="rounded-md border border-edge px-2 py-0.5 text-xs font-medium text-strong hover:bg-surface-3"
                onClick={() => { void continueLine(l.id); }}>
                Remove the rest
              </button>
            )}
            {dismiss(l.id)}
          </div>
        );
      })}
      {result && <div className={box}>{result}</div>}
    </div>,
    document.body,
  );
}
