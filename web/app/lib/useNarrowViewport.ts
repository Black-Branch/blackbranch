"use client";

import { createContext, createElement, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Q_NARROW } from "./deviceQueries.ts";
import { narrowCookieWrite } from "./viewportHint.ts";

// The server's guess at this request's viewport (viewportHint.ts), handed down by the page that
// made it. No provider = false: the desktop-first render every other page keeps.
const NarrowHintContext = createContext(false);

/**
 * Hands the server's guess to every useNarrowViewport below it, so the server render, the
 * hydration render and the first paint all have the phone shape on a phone. Also records this
 * device's real answer in the `bb_narrow` cookie after every load and on every crossing of the
 * breakpoint — the server's best source on the next load.
 */
export function NarrowHintProvider({ narrow, children }: { narrow: boolean; children?: ReactNode }) {
  useEffect(() => {
    const mql = window.matchMedia(Q_NARROW);
    const record = () => {
      const write = narrowCookieWrite(document.cookie, mql.matches, location.protocol === "https:");
      if (write) document.cookie = write;
    };
    record();
    mql.addEventListener("change", record);
    return () => mql.removeEventListener("change", record);
  }, []);
  return createElement(NarrowHintContext.Provider, { value: narrow }, children);
}

// matchMedia fires only when the query's truth CHANGES, not on every resize
// pixel, so subscribing is cheap.
function subscribe(onChange: () => void) {
  const mql = window.matchMedia(Q_NARROW);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * True when the viewport is below the narrow breakpoint.
 *
 * LAYOUT ONLY — this is not a device check. A coarse-pointer tablet at
 * 800px is NOT narrow but IS `deviceClass() === "mobile"`; the two questions
 * disagree there deliberately. See deviceQueries.ts.
 *
 * useSyncExternalStore is the right primitive for client-only external state:
 * the server snapshot is the server's guess (NarrowHintProvider; `false`, desktop,
 * without one) so it MATCHES the SSR'd HTML — no hydration mismatch — and React
 * then syncs to the real viewport value. That sync happens AFTER the server's HTML
 * has painted, so a wrong guess is a visible jump: the guess is what makes a phone's
 * first paint right, not this hook.
 *
 * There is deliberately no `usePointerCoarse` companion: every consumer of
 * that question reads the constant directly inside an effect or a non-React
 * module, and a hook nobody calls is an orphaned mechanism. `useTouchPrimary`
 * (useTouchPrimary.ts) exists because the terminal's key row needs that
 * question in a render.
 */
export function useNarrowViewport(): boolean {
  const hint = useContext(NarrowHintContext);
  return useSyncExternalStore(
    subscribe,
    narrowViewportNow,   // client snapshot
    () => hint,          // server snapshot: the server's guess
  );
}

/**
 * The same question, answered ONCE, outside React's render cycle.
 *
 * For the callers that want a viewport answer but must not re-answer it: the
 * hook is a live subscription, so anything derived from it changes when the
 * viewer resizes their window, and some derivations are start-of-playback
 * decisions that cannot be re-taken without restarting what they configured
 * (StreamView's `startMuted`). Client-only — `window` is read directly, so this
 * belongs in an effect or an event, never in a render path that also runs on
 * the server.
 */
export function narrowViewportNow(): boolean {
  return window.matchMedia(Q_NARROW).matches;
}
