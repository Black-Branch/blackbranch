"use client";

import { useState, useEffect, useRef } from "react";

// A pane's OWN width (ResizeObserver), for layouts that must answer to the
// space they are given rather than to the viewport: the community panel's
// capacity model (panelLayout.tsx) and the Forums tab's side-by-side / drill-in
// thread choice. Moved out of features/community so the Forums feature can
// share it without reaching past that feature's index.
//
// It holds only what the caller asks of the width (`pick`: a shape, a flag), never the pixels:
// React skips a render when the answer is the same, so a resize re-renders the pane only when
// its shape changes. Task 100 measured the pixel version on the pair: a splitter drag across
// Community re-rendered the whole panel (and every timeline row) on every pointer move. `pick`
// must answer with a primitive and be a stable (module-level) function.
export function useContainerWidth<T extends string | number | boolean>(pick: (width: number) => T): [React.RefObject<HTMLDivElement | null>, T] {
  const ref = useRef<HTMLDivElement>(null);
  const [answer, setAnswer] = useState<T>(() => pick(0));
  // The answer last handed to React: an unchanged one is not set at all (React would still run
  // the component once before bailing out of a same-value update).
  const last = useRef(answer);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const heard = (w: number) => {
      const next = pick(w);
      if (next === last.current) return;
      last.current = next;
      setAnswer(next);
    };
    const ro = new ResizeObserver((entries) => {
      const e = entries[0];
      if (e) heard(e.contentRect.width);
    });
    ro.observe(el);
    heard(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, [pick]);
  return [ref, answer];
}
