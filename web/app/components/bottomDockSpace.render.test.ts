// The area under the video (BottomDock) takes whatever the video leaves. The real dock, mounted,
// with the space it measures driven through its ResizeObserver:
// - its tab row shows alone whenever it fits, even when the open tab's content has no room (the
//   owner's choice, 2026-12-11: no faded empty strip under a video limited by its width);
// - a parked row (desktop compact) takes no height from the content;
// - while the video's edge is dragged the space changes every frame, and the dock renders only
//   when what it shows changes, never once per frame;
// - collapsing makes the closing tab's content inactive at once, during its exit.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/bottomDockSpace.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { Vod } from "../lib/vods.ts";

// The dock's space: its own height, reported to its observers by the test.
let leftover = 0;
const observers: Array<() => void> = [];
class DrivenObserver {
  private cb: (entries: unknown[]) => void;
  constructor(cb: (entries: unknown[]) => void) { this.cb = cb; }
  observe() { observers.push(() => this.cb([])); }
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { ResizeObserver: DrivenObserver, getComputedStyle: dom.window.getComputedStyle.bind(dom.window) });
(dom.window as unknown as Record<string, unknown>).ResizeObserver = DrivenObserver;
(dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
// The news feed answers one made-up item; everything else is not found.
const NEWS = { id: "n1", feedId: 1, feedTitle: "A made-up feed", guid: "n1", title: "A made-up headline", link: null, summary: null, imageUrl: null };
(globalThis as Record<string, unknown>).fetch = async (input: unknown) =>
  String(input).includes("/api/rss/items")
    ? new Response(JSON.stringify({ items: [NEWS] }), { status: 200, headers: { "Content-Type": "application/json" } })
    : new Response("{}", { status: 404 });
// The ticker watches whether it is on screen: here it always is.
class OnScreen {
  private cb: (e: unknown[]) => void;
  constructor(cb: (e: unknown[]) => void) { this.cb = cb; }
  observe() { this.cb([{ isIntersecting: true, boundingClientRect: { width: 100 } }]); }
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { IntersectionObserver: OnScreen });
(dom.window as unknown as Record<string, unknown>).IntersectionObserver = OnScreen;
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { configurable: true, get() { return (this as HTMLElement).hasAttribute("data-dock-root") ? leftover : 0; } });

const { default: BottomDock } = await import("@/app/components/BottomDock");
const { CHROME_INITIAL_PX, CHROME_TOP_H } = await import("../lib/chrome/chromeTokens.ts");
const { createRoot } = await import("react-dom/client");
const { writeHomeStore, resetHomeStore } = await import("../lib/homeStore.ts");
const ROW = CHROME_INITIAL_PX[CHROME_TOP_H];
const e = React.createElement;

const VODS: Vod[] = [{ id: "madeupvid01", title: "A made-up broadcast", duration: "1:00:00", when: "2 days ago" }];

async function mount({ barsOverlay = false, tab = "vods" }: { barsOverlay?: boolean; tab?: string } = {}) {
  resetStorage();
  dom.window.localStorage.setItem("dock_tab", tab);
  observers.length = 0;
  leftover = 0;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  let renders = 0;
  const col = { current: dom.window.document.createElement("div") };
  const tree = (overlay: boolean) => e(React.Profiler, { id: "dock", onRender: () => { renders++; } },
    e(BottomDock, { videoColRef: col, barsOverlay: overlay, vods: VODS, selectedVodId: null, onPickVod: () => {}, homeInitial: null, isSignedIn: false, live: false, onWatchCommunity: () => {} }));
  await act(async () => { root.render(tree(barsOverlay)); });
  const rootEl = host.firstElementChild as HTMLElement;
  rootEl.setAttribute("data-dock-root", "");
  const fade = rootEl.children[1] as HTMLElement; // the row and the content, faded together
  const body = fade.children[1] as HTMLElement; // the content under the row
  const space = async (px: number) => { leftover = px; await act(async () => { for (const o of observers) o(); }); };
  return {
    host, fade, body, space,
    rowShown: () => !fade.className.includes("opacity-0"),
    contentShown: () => !body.className.includes("opacity-0"),
    renders: () => renders,
    rerender: (overlay: boolean) => act(async () => { root.render(tree(overlay)); }),
    unmount: async () => { await act(async () => root.unmount()); host.remove(); },
  };
}

test("the tab row shows alone whenever it fits; the content needs room for its first line", async () => {
  const m = await mount();
  try {
    await m.space(ROW - 1);
    assert.equal(m.rowShown(), false, "no room for the row: the whole area fades");
    await m.space(ROW + 10);
    assert.equal(m.rowShown(), true, "the row fits: it shows, though the open tab's content cannot");
    assert.equal(m.contentShown(), false);
    await m.space(ROW + 200);
    assert.equal(m.rowShown(), true);
    assert.equal(m.contentShown(), true);
    assert.ok(m.body.textContent!.includes("A made-up broadcast"), "vacuity: the VODs tab is open");
  } finally { await m.unmount(); }
});

test("a parked row (desktop compact) takes no height from the content", async () => {
  const m = await mount({ barsOverlay: true });
  try {
    await m.space(40);
    assert.equal(m.contentShown(), true, "40 px is room for the content when the row is an overlay");
    await m.rerender(false);
    await m.space(40);
    assert.equal(m.contentShown(), false, "vacuity: with the row in the flow, 40 px is not");
  } finally { await m.unmount(); }
});

test("collapsing makes the closing tab's content inactive at once, while its exit still shows it", async () => {
  // The News tab's ticker, the one content whose activity is visible: an active crawl runs, an
  // inactive one is paused (and its feed stops polling, useRssFeed(active)).
  writeHomeStore({ news: [{ id: "n1" }] } as never);
  const m = await mount({ tab: "news" });
  try {
    await m.space(ROW + 60); // room for the ticker
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const track = () => m.body.querySelector(".feed-ticker-track");
    assert.ok(track(), `vacuity: the ticker runs: ${m.body.textContent}`);
    assert.equal(track()!.classList.contains("feed-ticker-paused"), false, "vacuity: open, it runs");
    const newsTab = [...m.host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "News")!;
    await act(async () => { newsTab.click(); }); // the open tab: collapse
    assert.ok(track(), "the content is still drawn for its pull-up exit");
    assert.ok(track()!.closest(".dock-tab-out"), "vacuity: it is the exit");
    assert.equal(track()!.classList.contains("feed-ticker-paused"), true, "inactive from the moment collapse starts");
  } finally { await m.unmount(); resetHomeStore(); }
});

test("a space that changes every frame renders the dock only when what it shows changes", async () => {
  const m = await mount();
  try {
    await m.space(ROW + 200);
    const before = m.renders();
    for (let px = ROW + 200; px < ROW + 320; px++) await m.space(px); // 120 frames of a drag, list view throughout
    // React may render once more after a real change before it can bail out of equal state
    // without rendering (its documented "may still render that component once"); never per frame.
    assert.ok(m.renders() - before <= 1, `${m.renders() - before} renders for 120 frames that change nothing shown`);
    await m.space(ROW + 10);
    assert.ok(m.renders() > before, "vacuity: a change of what shows renders");
  } finally { await m.unmount(); }
});
