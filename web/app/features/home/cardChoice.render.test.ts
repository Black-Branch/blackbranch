// Choices on a card (task 102, plan Task 7; after the review: ONE icon button on the title line and
// a menu), mounted inside HomeView with a layout owner: Sort always, Forum / Source only when the
// install has more than one; a pick is one write sent at once; Edit layout shows none; the page's
// first body asks for what the layout cookie says (a reload keeps it).
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/cardChoice.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";
process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream" });
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
const { HomeView } = await import("./HomeView.tsx");
const { productLayout, serializeLayout, setChoice, setOption, homeChoicesFor } = await import("./widgetLayout.ts");
const { shortId } = await import("../../lib/homeChoices.ts");
const { createRoot } = await import("react-dom/client");
type Layout = ReturnType<typeof productLayout>;
type Editor = import("./EditLayout.tsx").HomeEditor;
const doc = dom.window.document;

const base = {
  status: { live: false, viewers: null, community: null }, lastStream: null, vods: [], boards: null, platforms: [], generatedAt: "2026-09-25T12:00:00.000Z",
  threads: [{ roomId: "!a", roomName: "A", eventId: "$1", title: "A thread", replyCount: 1, lastTs: 0 }],
  news: [{ id: "n1", feedId: 1, feedTitle: "One", guid: "g1", title: "Headline", link: null, summary: null, imageUrl: null, publishedAt: null }],
};
const two = { forums: [{ id: shortId("!a"), name: "Clips" }, { id: shortId("!b"), name: "Suggestions" }], feeds: [{ id: shortId("1"), name: "One" }, { id: shortId("2"), name: "Two" }] };
const one = { forums: [two.forums[0]!], feeds: [two.feeds[0]!] };

async function mount(choices: typeof two, editing = false, layout0: Layout = productLayout(), news: unknown = base.news) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const box = { layout: layout0, writes: 0, saves: 0 };
  function Harness() {
    const [layout, setLayout] = React.useState<Layout>(layout0);
    const editor: Editor = {
      editing, setEditing: () => {},
      update: (fn) => { box.writes++; const next = fn(box.layout); if (serializeLayout(next) === serializeLayout(box.layout)) return; box.layout = next; setLayout(next); },
      reset: () => {}, saveForEveryone: async () => true, clearSite: async () => true, hasOwn: false, siteSet: false, isAdmin: false, signedIn: false,
      save: () => { box.saves++; },
    };
    return React.createElement(HomeView, {
      data: { ...base, news, choices } as never, loading: false, error: false, active: true, signedIn: false, variant: "grid", selectedVodId: null,
      onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {}, layout, editor,
    });
  }
  await act(async () => { root.render(React.createElement(Harness)); });
  /** The card's one choices control (an icon button on its title line). */
  const tool = (id: string) => host.querySelector<HTMLButtonElement>(`[data-widget="${id}"] [data-ctl="choices"]`);
  const menu = () => doc.querySelector<HTMLElement>('[role="menu"]');
  const items = () => [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
  const label = (b: HTMLElement) => b.textContent!.replace(/ \((chosen)\)$/, "").replace(/^✓/, "").trim();
  return { host, box, tool, menu, items, label, unmount: async () => { await act(async () => root.unmount()); host.remove(); doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove()); } };
}
const click = (el: HTMLElement) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });

test("Active threads: ONE icon button on its title line (a name, no visible words), the title shown in full beside it; its menu groups the choices — Sort, and Forum when the install has more than one; a pick is one write, sent at once", async () => {
  const m = await mount(two);
  const t = m.tool("threads")!;
  assert.ok(t, "the choices control");
  assert.equal(t.textContent, "", "an icon, no visible words");
  assert.equal(t.getAttribute("aria-label"), "Active threads choices");
  assert.equal(t.getAttribute("aria-haspopup"), "menu");
  assert.equal(t.hasAttribute("title"), false, "no title text");
  assert.match(m.host.querySelector('[data-widget="threads"] h2')!.textContent!, /^Active threads$/, "the title is whole, never pushed off its line");
  assert.equal(m.host.querySelectorAll('[data-widget="threads"] select').length, 0, "no selects on the line any more");
  await click(t);
  assert.ok(m.menu(), "the menu opens");
  const heads = [...m.menu()!.querySelectorAll("[data-choice-head]")].map((h) => h.textContent);
  assert.deepEqual(heads, ["Sort", "Forum"]);
  assert.deepEqual(m.items().map(m.label), ["Latest activity", "Newest", "Most replies", "All", "Clips", "Suggestions"]);
  assert.match(m.items()[0]!.textContent!, /✓/, "the chosen order is marked");
  assert.equal(m.items()[0]!.getAttribute("aria-checked"), "true", "and checked, as a choice row");
  assert.equal(m.items()[1]!.getAttribute("aria-checked"), "false");
  await click(m.items().find((b) => m.label(b) === "Most replies")!);
  assert.ok(!m.menu(), "closed after a pick");
  assert.ok(doc.activeElement === m.tool("threads"), "focus back on the button");
  assert.equal(m.box.writes, 1);
  assert.equal(m.box.saves, 1, "sent at once");
  assert.match(serializeLayout(m.box.layout), /threads\.o=r/);
  await click(m.tool("threads")!);
  await click(m.items().find((b) => m.label(b) === "Suggestions")!);
  assert.match(serializeLayout(m.box.layout), new RegExp(`threads\\.o=r\\.f=${shortId("!b")}`), "both choices on the card's token");
  await m.unmount();
});

test("News: its control and Source when the install has more than one feed; with one feed and nothing chosen, no control; with one forum, the threads menu has Sort only", async () => {
  const m = await mount(two);
  await click(m.tool("news")!);
  assert.equal(m.tool("news")!.getAttribute("aria-label"), "News choices");
  assert.deepEqual([...m.menu()!.querySelectorAll("[data-choice-head]")].map((h) => h.textContent), ["Source"]);
  await click(m.items().find((b) => m.label(b) === "Two")!);
  assert.match(serializeLayout(m.box.layout), new RegExp(`news\\.f=${shortId("2")}`));
  await m.unmount();
  const o = await mount(one);
  assert.equal(o.tool("news"), null, "one feed, nothing chosen: nothing to pick");
  await click(o.tool("threads")!);
  assert.deepEqual([...o.menu()!.querySelectorAll("[data-choice-head]")].map((h) => h.textContent), ["Sort"]);
  await o.unmount();
});

test("review 2: the choices control is there with the card's title switched off, and a saved choice can always be changed", async () => {
  const off = setOption(setChoice(productLayout(), "news", "f", shortId("2")), "news", "t", false);
  const m = await mount(one, false, setOption(off, "threads", "t", false));
  assert.ok(m.tool("threads"), "title off: the control is still there");
  assert.ok(m.tool("news"), "a saved source on an install that now has one feed: still changeable");
  await click(m.tool("news")!);
  await click(m.items().find((b) => m.label(b) === "All")!);
  assert.doesNotMatch(serializeLayout(m.box.layout), /news\.f=/, "back to All");
  await m.unmount();
});

test("review 1: with a source chosen, the News card never vanishes — no items (or a failed read) shows its empty state and keeps its control", async () => {
  const chosen = setChoice(productLayout(), "news", "f", shortId("2"));
  for (const news of [[], null]) {
    const m = await mount(two, false, chosen, news);
    const card = m.host.querySelector('[data-widget="news"]');
    assert.ok(card, `news ${JSON.stringify(news)}: the card stays`);
    assert.match(card!.textContent!, news === null ? /Couldn't load right now/ : /Nothing yet/);
    assert.ok(m.tool("news"), "its control stays");
    await m.unmount();
  }
  const def = await mount(two, false, productLayout(), []);
  assert.equal(def.host.querySelector('[data-widget="news"]'), null, "nothing chosen and no news: no card, as before");
  await def.unmount();
});

test("a saved forum the install no longer has reads as All; Edit layout shows no choices", async () => {
  const gone = setChoice(productLayout(), "threads", "f", "zzzzzz");
  const m = await mount(two, false, gone);
  await click(m.tool("threads")!);
  assert.match(m.items().find((b) => m.label(b) === "All")!.textContent!, /✓/);
  await m.unmount();
  const e = await mount(two, true);
  assert.equal(e.host.querySelectorAll('[data-ctl="choices"]').length, 0);
  await e.unmount();
});

test("a reload keeps the choices: the page's first body asks with the cookie's layout (homeChoicesFor), under the site's", () => {
  const mine = serializeLayout(setChoice(setChoice(productLayout(), "threads", "o", "n"), "news", "f", shortId("2")));
  assert.deepEqual(homeChoicesFor(null, mine), { sort: "n", forum: "all", source: shortId("2") });
  assert.deepEqual(homeChoicesFor(serializeLayout(setChoice(productLayout(), "threads", "o", "r")), null), { sort: "r", forum: "all", source: "all" }, "the site's choice when the person made none");
  const page = stripComments(fs.readFileSync(path.join(process.cwd(), "app/(main)/page.tsx"), "utf8"));
  assert.match(page, /getHomePayloadWithin\(1500, homeChoicesFor\(instanceString\("home\.layout"\), homeLayoutFromCookies\(\(n\) => c\.get\(n\)\?\.value\)\)\)/);
  assert.ok(page.trimEnd().endsWith("}"), "END anchor");
});

test("second review 3: a card with its title off reserves its first line's room for the fold arrow and the choices button (nothing of the first line sits under them)", async () => {
  const off = setOption(setOption(productLayout(), "threads", "t", false), "news", "t", false);
  const m = await mount(two, false, off);
  const room = (id: string) => m.host.querySelector(`[data-widget="${id}"]`)!.getAttribute("data-head-room");
  assert.equal(room("threads"), "tools", "the arrow and the choices button: the wider room");
  assert.equal(room("news"), "tools");
  await m.unmount();
  const o = await mount(one, false, off);
  assert.equal(o.host.querySelector('[data-widget="news"]')!.getAttribute("data-head-room"), "caret", "the arrow alone: its own room");
  await o.unmount();
  const on = await mount(two);
  assert.equal(on.host.querySelector('[data-widget="threads"]')!.getAttribute("data-head-room"), null, "title on: the title line keeps the room itself");
  await on.unmount();
});

test("second review 3: the signed-in own card (frameless, its arrow on the banner) never gets the first-line room", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = renderToStaticMarkup(React.createElement(HomeView, {
    data: { ...base, choices: two } as never, loading: false, error: false, active: false, signedIn: true, signedInAs: "@a:example.org", variant: "grid", selectedVodId: null,
    onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {}, layout: productLayout(),
    editor: { editing: false, setEditing: () => {}, update: () => {}, reset: () => {}, saveForEveryone: async () => true, clearSite: async () => true, hasOwn: false, siteSet: false, isAdmin: false, signedIn: true },
  }));
  const me = html.slice(html.indexOf('data-widget="me"') - 10, html.indexOf('data-widget="me"') + 300);
  assert.doesNotMatch(me, /data-head-room/);
});

test("second review nit: a press on the button that drags off (no click) never swallows the next keyboard Enter / Space", async () => {
  const m = await mount(two);
  const t = m.tool("threads")!;
  await click(t);
  assert.ok(m.menu(), "vacuity: open");
  await act(async () => { t.dispatchEvent(new dom.window.PointerEvent("pointerdown", { bubbles: true })); });
  await act(async () => { doc.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })); }); // the outside press closes it
  assert.ok(!m.menu(), "vacuity: closed by the press");
  // …the pointer is dragged off: no click. Later, Enter on the focused button (a click with detail 0):
  await act(async () => { t.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })); });
  assert.ok(m.menu(), "the keyboard opens it");
  await m.unmount();
});

test("third review F4: while the install's forums and feeds are unknown (their read failed), a saved forum is never shown as All — the Forum and Source choices wait for the list; Sort stays", async () => {
  const saved = setChoice(setChoice(productLayout(), "threads", "f", shortId("!b")), "news", "f", shortId("2"));
  const m = await mount(undefined as never, false, saved);
  await click(m.tool("threads")!);
  const heads = [...m.menu()!.querySelectorAll("[data-choice-head]")].map((h) => h.textContent);
  assert.deepEqual(heads, ["Sort"]);
  assert.equal(m.items().some((b) => m.label(b) === "All"), false, "no All marked for a forum the page cannot name");
  assert.equal(m.tool("news"), null, "News: no Source control until the feeds are known");
  assert.ok(m.host.querySelector('[data-widget="news"]'), "the card itself stays (a source is chosen)");
  await m.unmount();
});

test("the lead's look 3: a card that draws its own title line (the Leaderboard: its board's name, its own pr-7 for the arrow) gets no second title-off room — its title shows in full as before", async () => {
  const m = await mount(two);
  const boards = m.host.querySelector('[data-widget="boards"]');
  assert.ok(boards, "vacuity: the Leaderboard is drawn");
  assert.equal(boards!.getAttribute("data-head-room"), null);
  await m.unmount();
  const off = await mount(two, false, setOption(productLayout(), "threads", "t", false));
  assert.equal(off.host.querySelector('[data-widget="threads"]')!.getAttribute("data-head-room"), "tools", "a title switched off still reserves it");
  await off.unmount();
});
