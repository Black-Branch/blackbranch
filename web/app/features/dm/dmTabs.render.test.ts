// The DM tab strip, RENDERED per state: none, one, unread, a request, over the cap ("+N" and back),
// ✕ and tap; and the settings it reads are the registry's (same keys, defaults on, prePaint off).
// The host's behaviour (send-to keeps the tab, ✕ = Close, a reload rebuilds) is in
// dmWindowFrame.render.test.ts. Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/dm/dmTabs.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "../../lib/testDom.ts";
import { stripComments } from "../../lib/testSource.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

const ro = installResizeObserverStub();

const { DmTabs } = await import("./DmTabs.tsx");
const { foldTabs } = await import("./dmTabs.ts");
const { createRoot } = await import("react-dom/client");
type DmTab = import("./dmTabs.ts").DmTab;

const tab = (n: number, extra: Partial<DmTab> = {}): DmTab => ({ partner: `@p${n}:site.test`, username: `p${n}`, at: 100 + n, ...extra });

function mount(props: Partial<Parameters<typeof DmTabs>[0]> & { tabs: DmTab[] }) {
  const calls: string[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = (p: typeof props) => act(() => root.render(React.createElement(DmTabs, {
    folded: 0, collapsible: false, open: null, dot: () => false,
    onOpen: (t) => calls.push(`open ${t.username}`), onClose: (t) => calls.push(`close ${t.username}`), onExpand: (on) => calls.push(`expand ${on}`),
    ...p,
  })));
  render(props);
  const q = (s: string) => host.querySelector(s) as HTMLElement | null;
  const all = (s: string) => [...host.querySelectorAll(s)] as HTMLElement[];
  return { q, all, calls, render, unmount: () => { act(() => root.unmount()); host.remove(); } };
}
const click = (el: Element) => act(() => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });

test("no tab: nothing at all (the live chat is not pushed down)", () => {
  const m = mount({ tabs: [] });
  assert.equal(m.q("[data-dm-tabs]"), null);
  m.unmount();
});

test("one tab: the person's picture in a tab one tab tall; tap opens; the open one shows its ✕", () => {
  const m = mount({ tabs: [tab(1)] });
  const strip = m.q("[data-dm-tabs]")!;
  assert.equal(strip.getAttribute("role"), "toolbar", "buttons in a toolbar — never a tablist (check-chrome)");
  assert.match(strip.className, /\bh-9\b/, "one tab tall: a 32 px picture (the lists' size) plus the tab's edge");
  assert.match(strip.className, /\boverflow-x-auto\b/, "scrolls sideways, never widens the pane");
  // k, 2026-11-08: no bar behind the tabs — the strip floats over the chat's first lines and only
  // the tabs themselves take taps, so a line showing between two tabs is still readable and tappable.
  assert.match(strip.className, /\babsolute\b.*\btop-0\b/, "floats over the chat, hung from the top edge");
  assert.match(strip.className, /\bpointer-events-none\b/, "the empty strip lets taps through to the chat");
  assert.match(strip.className, /\[&>\*\]:pointer-events-auto/, "the tabs themselves take taps");
  const t = m.q('[data-dm-tab="@p1:site.test"]')!;
  assert.ok(t.querySelector("img.avatar, [data-letter-circle]"), "their picture");
  assert.equal(t.getAttribute("aria-label"), "Open your conversation with p1");
  assert.match(m.q("[data-dm-tab-wrap]")!.className, /rounded-b-lg/, "hangs from the top edge: rounded bottom corners");
  assert.match(m.q("[data-dm-tab-close]")!.className, /\bhidden group-hover:flex\b/, "not open: the ✕ shows on hover (a computer)");
  click(t);
  assert.deepEqual(m.calls, ["open p1"]);
  m.render({ tabs: [tab(1)], open: "@p1:site.test" });
  assert.equal(t.getAttribute("data-active"), "true");
  assert.equal(t.getAttribute("aria-label"), "Back to live chat — keep your conversation with p1");
  assert.match(m.q("[data-dm-tab-close]")!.className, /^flex /, "open: the ✕ is always there (a phone)");
  m.unmount();
});

test("unread: the dot; ✕ calls Close for that person", () => {
  const m = mount({ tabs: [tab(1), tab(2)], dot: (t) => t.username === "p2" });
  assert.equal(m.q('[data-dm-tab="@p1:site.test"] [data-dm-tab-dot]'), null);
  assert.ok(m.q('[data-dm-tab="@p2:site.test"] [data-dm-tab-dot]'), "p2 has something new");
  assert.equal(m.q('[data-dm-tab="@p2:site.test"]')!.getAttribute("aria-label"), "Open your conversation with p2 (new)");
  const x = m.all("[data-dm-tab-close]")[1]!;
  assert.equal(x.getAttribute("aria-label"), "Close your conversation with p2");
  click(x);
  assert.deepEqual(m.calls, ["close p2"]);
  m.unmount();
});

test("a request: its own words on the tab and its ✕", () => {
  const m = mount({ tabs: [tab(3, { invite: true, roomId: "!r", fresh: true })], dot: () => true });
  assert.equal(m.q("[data-dm-tab]")!.getAttribute("aria-label"), "Open p3's message request (new)");
  assert.equal(m.q("[data-dm-tab-close]")!.getAttribute("aria-label"), "Close p3's message request");
  assert.ok(m.q("[data-dm-tab-dot]"));
  m.unmount();
});

test("over the cap: '+N' unfolds them all, '‹' folds them again", () => {
  const tabs = Array.from({ length: 9 }, (_, i) => tab(i));
  const folded = foldTabs(tabs, { max: 6, expanded: false, keep: () => false });
  const m = mount({ tabs: folded.shown, folded: folded.folded });
  assert.equal(m.all("[data-dm-tab]").length, 5);
  const more = m.q("[data-dm-tab-more]")!;
  assert.equal(more.textContent, "+4");
  assert.equal(more.getAttribute("aria-label"), "Show 4 more conversations");
  click(more);
  assert.deepEqual(m.calls, ["expand true"]);
  const open = foldTabs(tabs, { max: 6, expanded: true, keep: () => false });
  m.render({ tabs: open.shown, folded: open.folded, collapsible: open.collapsible });
  assert.equal(m.all("[data-dm-tab]").length, 9);
  assert.equal(m.q("[data-dm-tab-more]"), null);
  click(m.q("[data-dm-tab-fewer]")!);
  assert.deepEqual(m.calls, ["expand true", "expand false"]);
  m.unmount();
});

test("the settings DmHost reads are the registry's: same keys, on by default, six tabs, prePaint off", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  const host = read("./DmHost.tsx");
  const reg = read("../../lib/settingsRegistry.ts");
  for (const [key, ls] of [["dmTabsOn", "chatStyle_dmTabs"], ["dmTabRequests", "chatStyle_dmTabRequests"], ["dmTabDots", "chatStyle_dmTabDots"], ["dmTabMax", "chatStyle_dmTabMax"]] as const) {
    assert.match(reg, new RegExp(`\\n  ${key}: E\\(\\{ ls: "${ls}", prePaint: false, behavior: true,`), `${key} entry`);
    assert.match(host, new RegExp(`useSetting\\("${ls}"\\)`), `DmHost reads ${ls}`);
  }
  for (const k of ["dmTabsOn", "dmTabRequests", "dmTabDots"]) assert.match(reg, new RegExp(`\\n  ${k}:\\s+true,`), `${k} on by default`);
  assert.match(reg, /\n  dmTabMax:\s+6,/);
  assert.match(host, /const tabsOn = useSetting\("chatStyle_dmTabs"\) !== "0";/, "unset = on");
  assert.match(host, /const maxTabs = Number\(useSetting\("chatStyle_dmTabMax"\)\) \|\| 6;/, "unset = six");
  assert.match(host, /\}\s*$/, "vacuity anchor: DmHost.tsx read to the end");
  assert.match(reg, /export function readValues\(\): Values \{/, "vacuity anchor: the registry read to its end");
});

// ── Task 84 (k, 2026-11-17) ──────────────────────────────────────────────────────────────────
const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));

test("5a: the tabs wear the other overlays' fill — the one token the pinned line reads (Settings › Overlays)", () => {
  // The token the pinned line over the same chat paints with, read from its source rather than restated.
  const pinned = /background: "var\((--[a-z-]+)/.exec(read("../../components/PinnedBanner.tsx"))?.[1];
  assert.equal(pinned, "--glass-bg", "vacuity: the pinned line's fill token");
  const m = mount({ tabs: [tab(1), tab(2), tab(3)], open: "@p2:site.test", folded: 2 });
  const filled = [...m.all("[data-dm-tab-wrap]"), m.q("[data-dm-tab-more]")!];
  assert.equal(filled.length, 4);
  for (const el of filled) {
    assert.equal(el.style.background, `var(${pinned})`, `${el.getAttribute("data-dm-tab-wrap") !== null ? "a tab" : "+N"} has its own fill`);
    assert.doesNotMatch(el.className, /\bbg-(surface|raised)/, "a second fill class beside the token");
  }
  // The open tab is told apart by its edge, not by another colour.
  const open = m.q('[data-dm-tab="@p2:site.test"]')!.closest("[data-dm-tab-wrap]")!;
  assert.match(open.className, /\bborder-edge-bright\b/);
  m.unmount();
});

test("5b: the strip publishes its width on the live column, and the pinned line starts past it", () => {
  const col = dom.window.document.createElement("div");
  col.setAttribute("data-live-col", "");
  dom.window.document.body.appendChild(col);
  const host = dom.window.document.createElement("div");
  col.appendChild(host);
  const width = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "offsetWidth");
  Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.hasAttribute("data-dm-tabs") ? 132 : 0; } });
  try {
    const root = createRoot(host);
    const props = { folded: 0, collapsible: false, open: null, dot: () => false, onOpen: () => {}, onClose: () => {}, onExpand: () => {} };
    act(() => root.render(React.createElement(DmTabs, { ...props, tabs: [tab(1), tab(2)] })));
    ro.fire();
    assert.equal(col.style.getPropertyValue("--dm-tabs-w"), "132px", "the strip's width is not on the column");
    const strip = host.querySelector("[data-dm-tabs]") as HTMLElement;
    assert.match(strip.className, /\bw-max\b/, "the strip is as wide as its tabs");
    assert.match(strip.className, /\bmax-w-full\b/, "…and scrolls sideways past the column's width");
    assert.doesNotMatch(strip.className, /\binset-x-0\b/, "a full-width strip leaves the pinned line no room");
    // Retry: every tab closed — the column no longer reserves anything.
    act(() => root.render(React.createElement(DmTabs, { ...props, tabs: [] })));
    assert.equal(col.style.getPropertyValue("--dm-tabs-w"), "", "a closed strip still pushes the pinned line aside");
    // Restart: a tab again — published again.
    act(() => root.render(React.createElement(DmTabs, { ...props, tabs: [tab(3)] })));
    ro.fire();
    assert.equal(col.style.getPropertyValue("--dm-tabs-w"), "132px");
    act(() => root.unmount());
    assert.equal(col.style.getPropertyValue("--dm-tabs-w"), "", "unmounted, the reservation stays");
  } finally {
    if (width) Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", width);
    col.remove();
  }
  // The pinned line reads it; while it shows, the tabs take at most half the column.
  const banner = read("../../components/PinnedBanner.tsx");
  assert.match(banner, /className="absolute top-0 right-0 z-10 p-1\.5 pointer-events-none"\s*style=\{\{ left: "var\(--dm-tabs-w, 0px\)" \}\}/, "the pinned line spans the whole top edge under the tabs");
  const css = readFileSync(new URL("../../globals.css", import.meta.url), "utf8");
  assert.match(css, /\n\[data-live-col\]:has\(\.pin-card\) \[data-dm-tabs\] \{ max-width: 50%; \}/, "with a pinned line the tabs can take the whole edge");
  // Both hang in the SAME column: the slot and the pinned line under the element that carries the mark.
  const side = read("../chat/ChatSidebar.tsx");
  const colAt = side.indexOf('data-live-col=""');
  assert.ok(colAt > 0, "the live column carries no data-live-col");
  assert.ok(side.indexOf("<DmTabSlot />", colAt) > colAt && side.indexOf("<PinnedBanner", colAt) > side.indexOf("<DmTabSlot />", colAt), "the tabs and the pinned line are not in the marked column");
});
