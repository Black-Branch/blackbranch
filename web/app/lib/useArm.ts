import { useEffect, useRef, useState } from "react";
// .ts extension on purpose: render tests load this under node --test.
import { useOutsideClick } from "./useOutsideClick.ts";

// A second-press confirm that cannot be lost by accident (task 111): moving the pointer off the
// button or focus leaving it does NOT un-arm it. The armed state ends only by a press somewhere
// else, Escape, the confirm itself, or its own time running out — and the button's visible label
// says it is armed the whole time, so the end is seen.
export function useArm<T extends HTMLElement = HTMLButtonElement>(ms = 10_000) {
  const [armed, setArmed] = useState(false);
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), ms);
    return () => clearTimeout(t);
  }, [armed, ms]);
  useOutsideClick(ref, () => setArmed(false), { enabled: armed, escape: true });
  return { armed, arm: () => setArmed(true), disarm: () => setArmed(false), ref };
}
