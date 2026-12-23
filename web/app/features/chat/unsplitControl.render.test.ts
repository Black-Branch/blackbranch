// Task 84, item 1 (k, 2026-11-17: "no button to unjoin live + community tab? … while also having a way
// to unsplit it?"). Joined, the bar's split button used to vanish: the only way apart was a pane
// header ("Expand …"), and with page tabs in the side panel the pair is ONE tab, "Live · Community",
// with no way apart at all. Now the split toggle stays while joined, named for what it does, and
// un-joins; the choice is remembered as the join is (localStorage `chat_split` since task 95, which
// retired the old boolean `chatSplit`; splitAnyTab.render.test.ts covers any pair).
//
// Mounted: the real ChatTabBar wired to the real useChatSplitView over a panel 800px wide, so a
// press goes through the hook's own persistence and a remount reads it back.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/unsplitControl.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = dom.window.MutationObserver;
// A side panel wide enough to split (SPLIT_AT is 640).
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { top: 0, left: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
};
const { ChatTabBar } = await import("./ChatTabBar.tsx");
const { useChatSplitView } = await import("../../lib/useChatSplitView.ts");
const { FoldedTabControl } = await import("../../components/FoldedTabControl.tsx");
const { createRoot } = await import("react-dom/client");

type Key = Parameters<typeof ChatTabBar>[0]["rowKeys"][number];
function Harness({ rowKeys, folded }: { rowKeys: Key[]; folded?: boolean }) {
  const v = useChatSplitView(rowKeys, null, () => {});
  return React.createElement("aside", { ref: v.asideRef, "data-split": v.split ? "on" : "off" },
    React.createElement(ChatTabBar, {
      compactOverlay: false, split: v.split, setSplitPref: v.setSplitPref, tab: v.tab, setTab: v.setTab,
      liveUnseen: false, matrixUnseen: false, setMatrixOpened: v.setMatrixOpened, rowKeys,
      contentTab: null, setContentTab: () => {}, unarmedTabs: [], onArmTab: () => {}, onCloseContentTab: () => {},
      splitAvailable: v.splitAvailable, splitPair: v.splitPair, splitNames: v.splitNames, pairReturn: v.pairReturn,
      selectPane: () => {}, mobileHidden: false,
    }),
    folded ? React.createElement(FoldedTabControl, {
      asideRef: v.asideRef, tab: v.tab, setTab: v.setTab, split: v.split, setSplitPref: v.setSplitPref, setMatrixOpened: v.setMatrixOpened,
      liveUnseen: false, matrixUnseen: false, splitAvailable: v.splitAvailable, splitPair: v.splitPair, splitNames: v.splitNames,
    }) : null);
}

async function mount(rowKeys: Key[], folded = false) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(Harness, { rowKeys, folded })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const aside = () => host.querySelector("aside")!;
  const button = (re: RegExp, within: Element = host) =>
    [...within.querySelectorAll("button")].find((b) => re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement | undefined;
  return { host, aside, button, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}
const press = (b: HTMLButtonElement) => act(async () => { b.click(); });

for (const [what, rowKeys] of [["the Live · Community pair", ["live", "matrix"]], ["page tabs in the side panel (the pair is one tab)", ["live", "matrix", "forums"]]] as const) {
  test(`${what}: joined, a labelled Unsplit button is in the bar, and pressing it un-joins`, async () => {
    resetStorage();
    const m = await mount([...rowKeys]);
    assert.equal(m.aside().getAttribute("data-split"), "on", "split by default on a wide panel");
    const bar = m.host.querySelector('[data-bar="chat-top"]')!;
    const un = m.button(/^Unsplit/, bar);
    assert.ok(un, "no Unsplit control in the bar while joined");
    assert.equal(un.tagName, "BUTTON", "a real button: reachable by Tab and Enter, and by touch");
    assert.equal(un.getAttribute("title"), un.getAttribute("aria-label"), "its name shows on hover too");
    assert.ok(un.hasAttribute("data-active"), "drawn pressed while joined");
    await press(un);
    assert.equal(m.aside().getAttribute("data-split"), "off", "the pair is still joined");
    assert.equal(dom.window.localStorage.getItem("chat_split"), JSON.stringify({ v: 1, pair: null }), "the choice is not remembered");
    // The same control joins them again.
    const sp = m.button(/^Split view/, bar);
    assert.ok(sp && !sp.hasAttribute("data-active"), "apart, the toggle offers Split view");
    await press(sp);
    assert.equal(m.aside().getAttribute("data-split"), "on");
    await m.unmount();
  });
}

test("restart: un-joined, a reload keeps them apart; joined again, a reload keeps them joined", async () => {
  resetStorage();
  let m = await mount(["live", "matrix"]);
  await press(m.button(/^Unsplit/)!);
  await m.unmount();
  m = await mount(["live", "matrix"]);
  assert.equal(m.aside().getAttribute("data-split"), "off", "a reload joined them again");
  await press(m.button(/^Split view/)!);
  await m.unmount();
  m = await mount(["live", "matrix"]);
  assert.equal(m.aside().getAttribute("data-split"), "on");
  await m.unmount();
});

test("the folded tab bar's floating pill un-joins too (the same toggle, the same name)", async () => {
  resetStorage();
  dom.window.document.documentElement.classList.add("chat-tabbar-hidden");
  const m = await mount(["live", "matrix"], true);
  const pill = m.host.querySelector("[data-folded-ctl]");
  assert.ok(pill, "the pill shows while the bar is folded");
  const un = m.button(/^Unsplit/, pill!);
  assert.ok(un, "the pill offers no Unsplit while joined");
  await press(un);
  assert.equal(m.aside().getAttribute("data-split"), "off");
  dom.window.document.documentElement.classList.remove("chat-tabbar-hidden");
  await m.unmount();
});
