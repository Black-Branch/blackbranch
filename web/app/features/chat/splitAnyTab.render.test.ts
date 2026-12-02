// Task 95 (k's list, item 10, 2026-11-17: "Universalize: any tab drawn over another can be split, and
// every split has a clear way to unsplit"). Task 84 built the Unsplit button for Live + Community; this
// is the general case: any two tabs of the side panel's bar side by side.
//
// Mounted: the real useChatSplitView + the real ChatTabBar + the real FoldedTabControl over a panel
// 800 px wide, with a row built as ChatSidebar builds it (live column keyed "live", Community behind
// its latch, the page tabs mapped by key from the hook's on-screen list) whose panes COUNT their
// mounts. The only copy here is selectPane's three-line body; ChatSidebar's own wiring is pinned
// at the end of this file.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/splitAnyTab.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";

installResizeObserverStub();
installRafStub();
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = dom.window.MutationObserver;
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
let PANEL_W = 800;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 0, left: 0, right: PANEL_W, bottom: 600, width: PANEL_W, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
};
const { ChatTabBar } = await import("./ChatTabBar.tsx");
const { useChatSplitView } = await import("../../lib/useChatSplitView.ts");
const { FoldedTabControl } = await import("../../components/FoldedTabControl.tsx");
const { usePublishActivePane, registerPaneTarget, getActiveTarget, _resetWindowLayerForTests } = await import("../../lib/chrome/windowLayer.ts");
const { isSiteTabKey } = await import("../../lib/tabRegistry.ts");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;

type Key = Parameters<typeof ChatTabBar>[0]["rowKeys"][number];
type SiteKey = Exclude<Key, "live" | "matrix">;
const mounts: Record<string, number> = {};
const unmounts: Record<string, number> = {};
function Pane({ k }: { k: string }) {
  const [el, setEl] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    mounts[k] = (mounts[k] ?? 0) + 1;
    return () => { unmounts[k] = (unmounts[k] ?? 0) + 1; };
  }, [k]);
  // Each pane registers a window-layer target, so the published pane can be read back as an element.
  React.useEffect(() => (el ? registerPaneTarget(k, el) : undefined), [k, el]);
  return React.createElement("div", { ref: setEl, "data-pane": k, tabIndex: 0 });
}
/** The hook's latest result, for the dot assertions (written after each commit). */
const probe: { v: ReturnType<typeof useChatSplitView> | null } = { v: null };

function Harness({ rowKeys, folded }: { rowKeys: Key[]; folded?: boolean }) {
  const [contentTab, setContentTab] = React.useState<SiteKey | null>(null);
  const v = useChatSplitView(rowKeys, contentTab);
  React.useEffect(() => { probe.v = v; });
  const activePane: Key = contentTab ?? v.tab;
  usePublishActivePane(activePane);
  // ChatSidebar's selectPane, the one copy in this file.
  const selectPane = (k: Key) => {
    if (k === "live") { setContentTab(null); v.setTab("live"); return; }
    if (k === "matrix") { setContentTab(null); v.setTab("matrix"); v.setMatrixOpened(true); return; }
    setContentTab(k);
  };
  const slot = (k: Key, child: React.ReactNode, visible: boolean) => React.createElement("div", {
    key: k, "data-slot": k, hidden: !visible, style: v.slotStyle(k), ...v.touchProps(k, selectPane),
  }, child);
  const arrange = {
    zone: "side", accepts: () => false, onDrop: () => {},
    menu: (k: Key) => { const b = v.besideItem(k, selectPane); return b ? [b] : []; },
  };
  return React.createElement("aside", { ref: v.asideRef, "data-split": v.split ? "on" : "off", "data-active": activePane },
    React.createElement(ChatTabBar, {
      compactOverlay: false, split: v.split, setSplitPref: v.setSplitPref, tab: v.tab, setTab: v.setTab,
      liveUnseen: v.liveUnseen, matrixUnseen: v.matrixUnseen, setMatrixOpened: v.setMatrixOpened, rowKeys,
      arrange, contentTab, setContentTab, unarmedTabs: [], onArmTab: () => {}, onCloseContentTab: () => {},
      splitAvailable: v.splitAvailable, splitPair: v.splitPair, splitNames: v.splitNames, pairReturn: v.pairReturn,
      selectPane, mobileHidden: false,
    }),
    React.createElement("div", { "data-row": "" },
      slot("live", React.createElement(Pane, { k: "live" }), v.liveVisible),
      v.pairOnScreen ? React.createElement("div", { key: "divider", "data-divider": "" }) : null,
      slot("matrix", v.matrixOpened ? React.createElement(Pane, { k: "matrix" }) : null, v.matrixVisible),
      v.onScreen.filter(isSiteTabKey).map((k) => slot(k, React.createElement(Pane, { k }), true)),
    ),
    folded ? React.createElement(FoldedTabControl, {
      asideRef: v.asideRef, tab: v.tab, setTab: v.setTab, split: v.split, setSplitPref: v.setSplitPref, setMatrixOpened: v.setMatrixOpened,
      liveUnseen: v.liveUnseen, matrixUnseen: v.matrixUnseen, splitAvailable: v.splitAvailable,
      splitPair: v.splitPair, splitNames: v.splitNames,
      onLeaveContentTab: () => setContentTab(null), rowKeys, contentTab, onOpenContentTab: selectPane,
    }) : null);
}

async function mount(rowKeys: Key[], folded = false) {
  for (const k of Object.keys(mounts)) { delete mounts[k]; delete unmounts[k]; }
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(Harness, { rowKeys, folded })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const aside = () => host.querySelector("aside")!;
  const bar = () => host.querySelector('[data-bar="chat-top"]')!;
  const button = (re: RegExp, within: Element = host) =>
    [...within.querySelectorAll("button")].find((b) => re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement | undefined;
  const tab = (label: string) => [...bar().querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.replace(/\s+/g, " ").includes(label));
  const tabNames = () => [...bar().querySelectorAll<HTMLElement>('[role="tab"]')].map((t) => t.querySelector(".chrome-tab-label")?.getAttribute("data-l"));
  const shown = () => [...host.querySelectorAll<HTMLElement>("[data-slot]")].filter((s) => !s.hidden).map((s) => s.getAttribute("data-slot"));
  const menuItems = () => [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  const openMenu = (label: string) => act(async () => {
    tab(label)!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  });
  const unmount = async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove());
    await new Promise((r) => setTimeout(r, 450));
  };
  return { host, aside, bar, button, tab, tabNames, shown, menuItems, openMenu, unmount };
}
const press = (b: HTMLElement) => act(async () => { b.click(); });
const touch = (el: Element) => act(async () => {
  el.dispatchEvent(new dom.window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "mouse", button: 0 }));
});
/** Start apart (a fresh device is joined Live + Community by the amnesty). */
const apart = () => { resetStorage(); _resetWindowLayerForTests(); dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null })); };
const stored = () => JSON.parse(dom.window.localStorage.getItem("chat_split") ?? "null") as { v: number; pair: { left: string; right: string } | null } | null;

test("amnesty: a person joined today (old `chatSplit` absent or \"1\") stays Live + Community; the old key is retired", async () => {
  for (const old of [null, "1"]) {
    resetStorage(); _resetWindowLayerForTests();
    if (old) dom.window.localStorage.setItem("chatSplit", old);
    const m = await mount(["live", "matrix"]);
    assert.equal(m.aside().getAttribute("data-split"), "on");
    assert.deepEqual(m.shown(), ["live", "matrix"]);
    assert.ok(m.button(/^Unsplit — show Live or Community, one at a time$/, m.bar()), "task 84's name for the pair");
    assert.deepEqual(stored(), { v: 1, pair: { left: "live", right: "matrix" } }, "the pair was not written in the new shape");
    assert.equal(dom.window.localStorage.getItem("chatSplit"), null, "the old boolean was not retired");
    await m.unmount();
  }
});

test("amnesty: a person who un-joined (old \"0\") stays apart, and the old key is retired", async () => {
  resetStorage(); _resetWindowLayerForTests();
  dom.window.localStorage.setItem("chatSplit", "0");
  const m = await mount(["live", "matrix"]);
  assert.equal(m.aside().getAttribute("data-split"), "off");
  assert.deepEqual(stored(), { v: 1, pair: null });
  assert.equal(dom.window.localStorage.getItem("chatSplit"), null);
  await press(m.button(/^Split view — Live and Community side by side$/, m.bar())!);
  assert.equal(dom.window.localStorage.getItem("chatSplit"), null, "a press wrote the old key again");
  assert.deepEqual(stored()?.pair, { left: "live", right: "matrix" });
  await m.unmount();
});

test("original path: the Split button puts the tab on screen beside the one looked at before; Unsplit keeps the last touched", async () => {
  resetStorage(); _resetWindowLayerForTests();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null }));
  const m = await mount(["live", "matrix", "forums", "news"]);
  await press(m.tab("Forums")!);
  assert.deepEqual(m.shown(), ["forums"]);
  const sp = m.button(/^Split view/, m.bar())!;
  assert.equal(sp.getAttribute("aria-label"), "Split view — Live and Forums side by side", "the button names the pair it will make");
  await press(sp);
  assert.deepEqual(m.shown(), ["live", "forums"], "Forums is not beside Live");
  assert.deepEqual(stored()?.pair, { left: "live", right: "forums" });
  // The bar: the pair is ONE tab, selected; Community keeps its own tab.
  assert.deepEqual(m.tabNames(), ["Live · Forums", "Community", "News"]);
  assert.equal(m.tab("Live · Forums")!.getAttribute("aria-selected"), "true");
  const un = m.button(/^Unsplit/, m.bar())!;
  assert.equal(un.getAttribute("aria-label"), "Unsplit — show Live or Forums, one at a time");
  assert.ok(un.hasAttribute("data-active"), "drawn pressed while joined");
  // Mounting: Forums stayed mounted through the join (it lives in the row, not over it); Live never remounted.
  assert.equal(mounts.forums, 1); assert.equal(unmounts.forums ?? 0, 0);
  assert.equal(mounts.live, 1); assert.equal(unmounts.live ?? 0, 0);
  // Touch Live, then Unsplit: Live stays on screen (the one last touched), Forums unmounts.
  await touch(m.host.querySelector('[data-pane="live"]')!);
  assert.equal(m.aside().getAttribute("data-active"), "live");
  await press(m.button(/^Unsplit/, m.bar())!);
  assert.deepEqual(m.shown(), ["live"]);
  assert.equal(unmounts.forums, 1, "Forums stayed mounted after it left the screen");
  assert.deepEqual(stored()?.pair ?? null, null);
  await m.unmount();
});

test("Unsplit with the right half last touched keeps the right half", async () => {
  apart();
  const m = await mount(["live", "matrix", "news"]);
  await press(m.tab("News")!);
  await press(m.button(/^Split view/, m.bar())!);
  await touch(m.host.querySelector('[data-pane="live"]')!);
  await touch(m.host.querySelector('[data-pane="news"]')!);
  await press(m.button(/^Unsplit/, m.bar())!);
  assert.deepEqual(m.shown(), ["news"]);
  await m.unmount();
});

test("the tab's menu: \"Open beside <the tab on screen>\" on every other tab; it joins them", async () => {
  resetStorage(); _resetWindowLayerForTests();
  const m = await mount(["live", "matrix", "forums", "news"]);
  // Joined Live + Community (amnesty); look at Community alone? No: it is in the pair. Open News beside Community.
  await touch(m.host.querySelector('[data-pane="matrix"]')!);
  assert.equal(m.aside().getAttribute("data-active"), "matrix");
  await m.openMenu("News");
  const item = m.menuItems().find((b) => /^Open beside /.test(b.textContent ?? ""));
  assert.ok(item, `no "Open beside" item: ${m.menuItems().map((b) => b.textContent).join(", ")}`);
  assert.equal(item.textContent, "Open beside Community");
  await press(item);
  assert.deepEqual(m.shown(), ["matrix", "news"]);
  assert.deepEqual(stored()?.pair, { left: "matrix", right: "news" });
  assert.equal(m.aside().getAttribute("data-active"), "news", "the tab just opened is the one touched");
  // A half's own tab (the pair tab) offers no "Open beside" itself.
  await m.openMenu("Community · News");
  assert.ok(!m.menuItems().some((b) => /^Open beside/.test(b.textContent ?? "")));
  await m.unmount();
});

test("two halves, one of everything else: the window layer follows the half last touched", async () => {
  apart();
  const m = await mount(["live", "matrix", "forums"]);
  await press(m.tab("Forums")!);
  await press(m.button(/^Split view/, m.bar())!);
  assert.equal(getActiveTarget(), m.host.querySelector('[data-pane="forums"]'), "the half picked last is not the active pane");
  await touch(m.host.querySelector('[data-pane="live"]')!);
  assert.equal(getActiveTarget(), m.host.querySelector('[data-pane="live"]'), "touching Live did not move the window layer");
  // A key typed inside a half counts as a touch too.
  await act(async () => { m.host.querySelector('[data-pane="forums"]')!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "j", bubbles: true })); });
  assert.equal(getActiveTarget(), m.host.querySelector('[data-pane="forums"]'));
  // Clicking the pair tab after looking elsewhere returns to the half last touched.
  await press(m.tab("Community")!);
  assert.deepEqual(m.shown(), ["matrix"]);
  await press(m.tab("Live · Forums")!);
  assert.deepEqual(m.shown(), ["live", "forums"]);
  assert.equal(m.aside().getAttribute("data-active"), "forums");
  await m.unmount();
});

test("unseen dots: a half on screen never lights its dot; the pair tab shows either half's", async () => {
  apart();
  const m = await mount(["live", "matrix", "forums"]);
  await press(m.tab("Forums")!);
  await press(m.button(/^Split view/, m.bar())!);
  await act(async () => { probe.v!.markLiveUnseen(); });
  assert.equal(probe.v!.liveUnseen, false, "Live is on screen in a half and still lit its dot");
  await press(m.tab("Community")!);
  await act(async () => { probe.v!.markLiveUnseen(); });
  assert.equal(probe.v!.liveUnseen, true, "Live is off screen and did not light");
  assert.ok(m.tab("Live · Forums")!.querySelector(".chrome-tab-dot"), "the pair tab does not carry its half's dot");
  await press(m.tab("Live · Forums")!);
  assert.equal(probe.v!.liveUnseen, false, "coming on screen did not clear it");
  await m.unmount();
});

test("Escape does not unsplit", async () => {
  resetStorage(); _resetWindowLayerForTests();
  const m = await mount(["live", "matrix"]);
  await act(async () => { doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await act(async () => { m.host.querySelector('[data-pane="live"]')!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(m.aside().getAttribute("data-split"), "on");
  await m.unmount();
});

test("restart: a reload restores the pair; a stored tab the bar no longer shows falls back to no split, silently, and keeps the pair", async () => {
  apart();
  let m = await mount(["live", "matrix", "forums"]);
  await press(m.tab("Forums")!);
  await press(m.button(/^Split view/, m.bar())!);
  await m.unmount();
  m = await mount(["live", "matrix", "forums"]);
  assert.equal(m.aside().getAttribute("data-split"), "on", "a reload lost the pair");
  assert.deepEqual(m.tabNames(), ["Live · Forums", "Community"]);
  await press(m.tab("Live · Forums")!);
  assert.deepEqual(m.shown(), ["live", "forums"]);
  await m.unmount();
  // Forums closed (or moved under the video, or switched off): the bar no longer shows it.
  m = await mount(["live", "matrix"]);
  assert.equal(m.aside().getAttribute("data-split"), "off");
  assert.deepEqual(m.shown(), ["live"]);
  assert.ok(m.button(/^Split view — Live and Community side by side$/, m.bar()), "the button names the pair it would make now");
  assert.deepEqual(stored()?.pair, { left: "live", right: "forums" }, "the stored pair was dropped");
  await m.unmount();
  // Back: so is the split.
  m = await mount(["live", "matrix", "forums"]);
  assert.equal(m.aside().getAttribute("data-split"), "on");
  await m.unmount();
});

test("retry: below 640 px of panel the split stands down to one pane and keeps the pair; wide again, it is back", async () => {
  resetStorage(); _resetWindowLayerForTests();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: { left: "live", right: "news" } }));
  PANEL_W = 600;
  let m = await mount(["live", "matrix", "news"]);
  assert.equal(m.aside().getAttribute("data-split"), "off");
  assert.equal(m.button(/^(Split view|Unsplit)/, m.bar()), undefined, "a narrow panel offers a split it cannot show");
  assert.deepEqual(m.shown(), ["live"]);
  await m.openMenu("News");
  assert.ok(!m.menuItems().some((b) => /^Open beside/.test(b.textContent ?? "")), "a narrow panel offers Open beside");
  assert.deepEqual(stored()?.pair, { left: "live", right: "news" });
  await m.unmount();
  PANEL_W = 800;
  m = await mount(["live", "matrix", "news"]);
  assert.equal(m.aside().getAttribute("data-split"), "on");
  await m.unmount();
});

test("the folded pill: the same toggle, the same name; picking a half un-joins to it", async () => {
  apart();
  doc.documentElement.classList.add("chat-tabbar-hidden");
  const m = await mount(["live", "matrix", "forums"], true);
  await press(m.tab("Forums")!);
  const pill = () => m.host.querySelector("[data-folded-ctl]")!;
  await press(m.button(/^Split view/, pill())!);
  assert.deepEqual(m.shown(), ["live", "forums"]);
  const un = m.button(/^Unsplit/, pill())!;
  assert.equal(un.getAttribute("aria-label"), "Unsplit — show Live or Forums, one at a time");
  // Picking a half in the pill shows that half alone.
  const forumsInPill = [...pill().querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.includes("Forums"))!;
  await press(forumsInPill);
  assert.deepEqual(m.shown(), ["forums"]);
  assert.equal(m.aside().getAttribute("data-split"), "off");
  doc.documentElement.classList.remove("chat-tabbar-hidden");
  await m.unmount();
});

test("a refused tab's menu item is drawn disabled with the reason, and does nothing", async () => {
  // The flag is built and no tab carries it today (splitPair.test.ts); the menu's disabled row is
  // shown here through Sections itself.
  const { Sections } = await import("../../components/chrome/Sections.tsx");
  const host = doc.createElement("div"); doc.body.appendChild(host);
  const root = createRoot(host);
  let ran = 0;
  await act(async () => {
    root.render(React.createElement(Sections<"a" | "b">, {
      items: [{ key: "a", label: "A" }, { key: "b", label: "B" }], value: "a", onChange: () => {}, label: "x",
      arrange: { zone: "z", accepts: () => false, onDrop: () => {}, menu: () => [{ label: "Open beside A", run: () => { ran++; }, disabled: "B cannot share the panel." }] },
    }));
  });
  const b = [...host.querySelectorAll<HTMLElement>('[role="tab"]')][1]!;
  await act(async () => { b.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })); });
  const item = doc.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]')!;
  assert.equal(item.getAttribute("aria-disabled"), "true");
  assert.match(item.textContent ?? "", /Open beside A/);
  assert.match(item.textContent ?? "", /B cannot share the panel\./, "the reason is not shown");
  await press(item);
  assert.equal(ran, 0, "a disabled row ran");
  await act(async () => { root.unmount(); }); host.remove();
  doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove());
});

test("ChatSidebar wires the same pieces this harness mounts", () => {
  const src = stripComments(readFileSync(join(process.cwd(), "app", "features", "chat", "ChatSidebar.tsx"), "utf8"));
  assert.match(src, /useChatSplitView\(rowKeys, contentTab\)/, "the hook is not fed the bar's row and the page tab on screen");
  assert.match(src, /usePublishActivePane\(activePane\)/);
  // The page tabs render IN the row, by key, from the hook's on-screen list (so joining never remounts one).
  assert.match(src, /!pagerOn && deskContent\.map\(\(k\) => \(\s*<div key=\{k\}/);
  assert.match(src, /const deskContent = onScreen\.filter\(isSiteTabKey\);/);
  for (const k of ["live", "matrix"]) assert.match(src, new RegExp(`touchProps\\("${k}", selectPane\\)`), `${k} does not take a touch`);
  assert.match(src, /touchProps\(k, selectPane\)/, "a page tab's half does not take a touch");
  assert.match(src, /besideItem\(k, selectPane\)/, "the tab menu has no Open beside");
  assert.match(src, /<\/aside>\s*\);\s*\}\s*$/, "vacuity anchor");
});
