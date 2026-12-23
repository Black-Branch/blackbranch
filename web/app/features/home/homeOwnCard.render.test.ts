// The own card on Home (task 102, plan Task 6), mounted for real inside HomeView with a layout
// owner: each of its sections (stats, status, account) folds by its own control — one write, focus
// stays on that control — and a fold by hand lets go of a saved height; the profile editor and the
// sign-up steps open ABOVE the grid at full width with the own card's cell left out, and the cell
// comes back when they close; the card that spans the whole line says so for the stylesheet.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/homeOwnCard.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";
process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream" });
installResizeObserverStub();
installRafStub();
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(dom.window.HTMLElement.prototype as unknown as { animate: unknown }).animate = function () {
  const a = { cancel() {}, finish() {}, onfinish: null as null | (() => void), oncancel: null };
  setTimeout(() => a.onfinish?.(), 0);
  return a;
};
const { HomeView, wholeAt } = await import("./HomeView.tsx");
const { productLayout, serializeLayout, setSize } = await import("./widgetLayout.ts");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
type Layout = ReturnType<typeof productLayout>;
const doc = dom.window.document;
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

/** A fake server: the stored sign-up step, and "not here" for everything else the card asks. */
function fakeServer(step: unknown) {
  (globalThis as unknown as { fetch: unknown }).fetch = async (input: unknown) => {
    const url = String(input);
    if (url.includes("/api/home/me")) return new Response(JSON.stringify({ step }), { headers: { "content-type": "application/json" } });
    if (url.includes("/api/account-links")) return new Response(JSON.stringify({ configuredPlatforms: ["twitch"] }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
  };
}

const data = { status: { live: false, viewers: null, community: null }, lastStream: null, news: [], vods: [], threads: [], boards: null, platforms: [], generatedAt: "2026-09-25T12:00:00.000Z" };
type Editor = import("./EditLayout.tsx").HomeEditor;
const props = (layout: Layout, editor?: Editor) => ({
  data: data as never, loading: false, error: false, active: true, signedIn: true, signedInAs: "@someone:site.test", variant: "grid" as const, selectedVodId: null,
  onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {}, layout, editor,
});

async function mount(layout0: Layout = productLayout()) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const box = { layout: layout0, writes: 0, saves: 0 };
  function Harness() {
    const [layout, setLayout] = React.useState<Layout>(layout0);
    const editor: Editor = {
      editing: false, setEditing: () => {},
      update: (fn: (l: Layout) => Layout) => { box.writes++; const next = fn(box.layout); if (serializeLayout(next) === serializeLayout(box.layout)) return; box.layout = next; setLayout(next); },
      reset: () => {}, saveForEveryone: async () => true, clearSite: async () => true, hasOwn: false, siteSet: false, isAdmin: false, signedIn: true,
      save: () => { box.saves++; },
    };
    return React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(HomeView, props(layout, editor)));
  }
  await act(async () => { root.render(React.createElement(Harness)); });
  await act(async () => { await tick(); await tick(); });
  return {
    host, box,
    me: () => host.querySelector<HTMLElement>('[data-widget="me"]'),
    fold: (k: string) => host.querySelector<HTMLElement>(`[data-me-fold="${k}"]`),
    button: (label: RegExp) => [...host.querySelectorAll("button")].find((b) => label.test(b.textContent ?? "")) ?? null,
    click: async (el: Element) => { await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); }); },
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
const opt = (l: Layout, k: string) => l.find((p) => p.id === "me")!.opts[k];

test("each section of the own card folds by its own control: one write each (sent at once), focus stays on that control, and it opens again", async () => {
  fakeServer("done");
  const m = await mount();
  assert.ok(m.me(), "vacuity: the own card is drawn");
  for (const [k, word] of [["t", "stats"], ["s", "status"]] as const) {
    const c = m.fold(k)!;
    assert.ok(c, `${word}: a fold control`);
    assert.equal(c.getAttribute("aria-expanded"), "true");
    c.focus();
    const writes = m.box.writes;
    await m.click(c);
    assert.equal(m.box.writes, writes + 1, `${word}: one write`);
    assert.equal(opt(m.box.layout, k), "1", `${word}: folded, remembered`);
    assert.ok(doc.activeElement === m.fold(k) && m.fold(k) === c, `${word}: focus stays on the same control`);
    assert.equal(c.getAttribute("aria-expanded"), "false");
    assert.match(m.me()!.querySelector(`[data-me-section="${k === "t" ? "stats" : "status"}"]`)!.textContent!, new RegExp(word, "i"), `${word}: folded it shows its name`);
    await m.click(c);
    assert.equal(opt(m.box.layout, k), undefined, `${word}: open again (the default stores nothing)`);
  }
  assert.ok(m.box.saves >= 4, "each fold sends the account's copy at once (no Done in normal use)");
  // The account: half folded by default; its first row opens it, and folds it back to half.
  const row = () => m.me()!.querySelector<HTMLElement>('[data-me-section="account"] button')!;
  assert.equal(opt(m.box.layout, "a"), undefined, "vacuity: the default, half folded");
  assert.doesNotMatch(m.me()!.textContent!, /Sign out/, "half: the rows behind its first one");
  await m.click(row());
  assert.equal(opt(m.box.layout, "a"), "0", "opened: remembered");
  assert.match(m.me()!.textContent!, /Sign out/, "open: every row");
  // The lead's look 4: each row keeps to one line and ends in an ellipsis (its words in a truncating span).
  for (const b of m.me()!.querySelectorAll<HTMLElement>('[data-me-section="account"] button')) {
    const words = [...b.querySelectorAll("span.truncate")].map((x) => x.textContent).join("");
    assert.ok(words.trim().length > 0, `a row's words are in a truncating span: ${b.textContent}`);
  }
  await m.click(row());
  assert.equal(opt(m.box.layout, "a"), undefined, "back to half");
  await m.unmount();
});

test("a fold by hand lets go of a saved height: the card follows its sections again", async () => {
  fakeServer("done");
  const m = await mount(setSize(productLayout(), "me", 1, 6));
  assert.equal(m.box.layout.find((p) => p.id === "me")!.h, 6, "vacuity: a height was saved");
  // Six rows are fewer than its sections need: status gave way by size, so its control opens it.
  assert.equal(m.fold("s")!.getAttribute("aria-expanded"), "false", "vacuity: status folded by size");
  await m.click(m.fold("s")!);
  assert.equal(m.box.layout.find((p) => p.id === "me")!.h, null, "the saved height is let go");
  assert.equal(m.fold("s")!.getAttribute("aria-expanded"), "true", "and status shows again");
  await m.unmount();
});

test("Edit profile opens the editor ABOVE the grid at full width and the own card's cell is left out; Done brings the cell back; nothing of the sign-up walk is written", async () => {
  fakeServer("done");
  const m = await mount();
  await m.click(m.button(/Edit profile/)!);
  const above = m.host.querySelector("[data-home-above]");
  assert.ok(above?.querySelector("[data-profile-edit]"), "the editor is above the grid");
  assert.ok(!m.me(), "no own-card cell meanwhile");
  const grid = m.host.querySelector("[data-home-grid]")!;
  assert.ok(above!.compareDocumentPosition(grid) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "the editor comes before the grid (reading order)");
  await m.click(m.button(/^Done$/)!);
  assert.ok(m.me(), "Done: the cell is back");
  assert.ok(!m.host.querySelector("[data-home-above]"), "and nothing above the grid");
  await m.unmount();
});

test("a newcomer's sign-up step is drawn ABOVE the grid, the own card's cell left out; the other cards take the cells from the top", async () => {
  fakeServer(null);
  const m = await mount();
  const step = m.host.querySelector("[data-home-above] [data-signup-step]");
  assert.ok(step, "the step is above the grid");
  assert.ok(!m.me(), "no own-card cell");
  const first = m.host.querySelector<HTMLElement>("[data-home-grid] > [data-widget]")!;
  assert.match(first.getAttribute("style") ?? "", /--p4:\s*1 \/ 1 \//, "the first card starts at the top-left: no hole where the own card was");
  await m.unmount();
});

test("the own card that spans the whole line says at which column counts (data-whole), and its stats and status share one row container the stylesheet lays out", () => {
  const html = renderToStaticMarkup(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(HomeView, props(setSize(productLayout(), "me", "f", null)))));
  const me = html.slice(html.indexOf('data-widget="me"') - 200, html.indexOf('data-widget="me"') + 400);
  assert.match(me, /data-whole="2 3 4"/);
  assert.match(html, /data-me-row/);
  const narrow = renderToStaticMarkup(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(HomeView, props(productLayout()))));
  // One column wide by default: beside the cards on 3 and 4 columns (never wide there); on two it
  // grows into the whole line (What's going on, two wide, goes under it), and there it is wide.
  assert.match(narrow.slice(narrow.indexOf('data-widget="me"') - 200, narrow.indexOf('data-widget="me"') + 400), /data-whole="2"/);
  assert.equal(wholeAt(["1 / 1 / span 8 / span 1", "1 / 1 / span 8 / span 2", "1 / 1 / span 8 / span 1", "1 / 2 / span 8 / span 3"]), "2");
});

test("placement: the own card grown into the whole line (two columns) is placed with its wide rows; beside the cards (three, four) with its narrow ones", async () => {
  const { cellsAt } = await import("./HomeView.tsx");
  const { meRows } = await import("./cardRows.ts");
  const { flowOf } = await import("./widgetLayout.ts");
  const cards = flowOf(productLayout(), (id) => id !== "here" && id !== "highlights");
  const facts = { signedIn: true, statusLines: 1 };
  const half = { stats: true, status: true, account: "half" as const };
  const me = (cols: 1 | 2 | 3 | 4) => cellsAt(cards, facts, cols).find((c) => c.id === "me")!;
  assert.equal(`${me(2).w},${me(2).h}`, `2,${meRows(half, true)}`, "two columns: the whole line, side by side");
  assert.equal(`${me(3).w},${me(3).h}`, `1,${meRows(half)}`, "three: one column, stacked");
  assert.equal(`${me(1).w},${me(1).h}`, `1,${meRows(half)}`, "one column is never wide");
  assert.equal(cellsAt(cards, { signedIn: false, statusLines: 1 }, 2).find((c) => c.id === "me")!.h, 4, "signed out: the sign-in card's own rows");
});

test("second fix round A: the own card's panel IS its cell — the slot, the panel and the card's body fill it, and the banner grows to take what is left; one fixed height per part (the bio and the read line one clamped line each, the status choices two by two)", () => {
  const html = renderToStaticMarkup(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(HomeView, props(productLayout()))));
  assert.match(html, /<div data-home-left="card" class="min-w-0 flex-1 flex flex-col">/, "the slot fills the cell");
  assert.match(html, /<div data-home-left="card" class="min-w-0 flex-1 flex flex-col"><div class="flex-1 flex flex-col">/, "the panel fills the slot");
  assert.match(html, /class="relative min-h-18 flex-1 bg-surface-3 overflow-hidden"/, "the banner takes what is left");
  assert.match(html, /class="grid grid-cols-2 gap-1 px-3"/, "the status choices two by two");
  const src = readFileSync(join(process.cwd(), "app/components/ProfileCardBody.tsx"), "utf8");
  assert.match(src, /\{me\?\.bio && <p className=\{`text-xs text-body mt-1 break-words\$\{home \? " line-clamp-1" : ""\}`\}>\{me\.bio\}<\/p>\}/, "the bio on Home: one clamped line (after the lead's look)");
  assert.doesNotMatch(html.slice(html.indexOf("data-home-left")), /mt-auto/, "nothing pushed: the banner is the elastic part");
});
