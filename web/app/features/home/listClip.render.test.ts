// A list card shows whole lines only; at a larger text size a line can wrap into the clipped-off
// column (globals.css .home-lines). Such a line must not take keyboard focus (task 102, after the
// review): each list marks the lines its box does not fully show `inert`, from an
// IntersectionObserver rooted at the list (no layout read of ours). jsdom has no observer: a stub
// records it and plays the browser's answers.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/listClip.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { createRoot } = await import("react-dom/client");

type Cb = (entries: { target: Element; intersectionRatio: number }[]) => void;
const observers: { cb: Cb; root: Element | null; seen: Element[] }[] = [];
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
  o: { cb: Cb; root: Element | null; seen: Element[] };
  constructor(cb: Cb, opts: { root?: Element | null }) { this.o = { cb, root: opts?.root ?? null, seen: [] }; observers.push(this.o); }
  observe(el: Element) { this.o.seen.push(el); }
  unobserve() {}
  disconnect() { this.o.seen = []; }
};
const { ThreadsWidget } = await import("./widgets/ThreadsWidget.tsx");
const { NewsWidget } = await import("./widgets/NewsWidget.tsx");
const { HighlightsWidget } = await import("./widgets/HighlightsWidget.tsx");

const threads = [1, 2, 3].map((i) => ({ roomId: "!r", roomName: "R", eventId: `$${i}`, title: `Thread ${i}`, replyCount: 0, lastTs: 0 }));
const news = [1, 2, 3].map((i) => ({ id: `n${i}`, feedId: 1, feedTitle: "F", guid: `g${i}`, title: `H${i}`, link: null, summary: null, imageUrl: null, publishedAt: null }));
const pins = [1, 2, 3].map((i) => ({ id: i, platform: "native", name: "a", text: `p${i}`, emotes: null, ts: 0 }));

for (const [name, el] of [
  ["Active threads", () => React.createElement(ThreadsWidget, { threads, loading: false, nowMs: 0, count: 3 })],
  ["News", () => React.createElement(NewsWidget, { news, loading: false, nowMs: 0, count: 3, onOpenNews: () => {} })],
  ["Highlights", () => React.createElement(HighlightsWidget, { highlights: pins as never, loading: false, nowMs: 0, count: 3 })],
] as const) {
  test(`${name}: a line the list does not fully show is inert (no focus), and stops being so when it shows again`, async () => {
    observers.length = 0;
    const host = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(el()); });
      const ul = host.querySelector("ul.home-lines")!;
      const o = observers.find((x) => x.root === ul);
      assert.ok(o, "an observer rooted at the list");
      const lis = [...ul.children];
      assert.equal(o!.seen.length, 3, "every line is watched");
      await act(async () => { o!.cb([{ target: lis[0]!, intersectionRatio: 1 }, { target: lis[1]!, intersectionRatio: 1 }, { target: lis[2]!, intersectionRatio: 0 }]); });
      assert.equal(lis[2]!.hasAttribute("inert"), true, "clipped away: inert");
      assert.equal(lis[0]!.hasAttribute("inert"), false);
      await act(async () => { o!.cb([{ target: lis[2]!, intersectionRatio: 1 }]); });
      assert.equal(lis[2]!.hasAttribute("inert"), false, "shown again: focusable");
    } finally {
      await act(async () => { root.unmount(); });
      host.remove();
    }
  });
}

test("second review: a refresh with the same number of DIFFERENT rows watches the new rows (a clipped new row is inert)", async () => {
  observers.length = 0;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const rows = (from: number) => [0, 1, 2].map((i) => ({ roomId: "!r", roomName: "R", eventId: `$${from + i}`, title: `Thread ${from + i}`, replyCount: 0, lastTs: 0 }));
  try {
    await act(async () => { root.render(React.createElement(ThreadsWidget, { threads: rows(1), loading: false, nowMs: 0, count: 3 })); });
    await act(async () => { root.render(React.createElement(ThreadsWidget, { threads: rows(10), loading: false, nowMs: 0, count: 3 })); });
    const ul = host.querySelector("ul.home-lines")!;
    const lis = [...ul.children];
    const o = observers.filter((x) => x.root === ul).at(-1)!;
    assert.ok(lis.every((li) => o.seen.includes(li)), "every refreshed row is watched");
    await act(async () => { o.cb([{ target: lis[2]!, intersectionRatio: 0 }]); });
    assert.equal(lis[2]!.hasAttribute("inert"), true);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
