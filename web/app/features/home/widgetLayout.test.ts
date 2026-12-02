// The Home widget layout model (widgetLayout.ts): the three layers, the stored form "2:" (a size in
// cells and content choices, task 102), reading "1:", the edits.
// Run: node --test app/features/home/widgetLayout.test.ts
import { test } from "node:test";
import { mkdtempSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import {
  WIDGETS, productLayout, parseLayout, serializeLayout, resolveLayout, flowOf, signInKept, setFolded, moveToEnd,
  setSize, setChoice, choiceOf, homeChoicesOf, setOption, hideWidget, addWidget, moveTo, moveBy, positionOf, optionOn,
  type HomeWidgetId, type HomeLayout, type Placement,
} from "./widgetLayout.ts";
import { shortId, choicesFromQuery, choicesQuery, choicesKnown, DEFAULT_CHOICES } from "../../lib/homeChoices.ts";

// The readers from before: fixtures/widgetLayout.<sha>.ts.txt is `git show
// <sha>:web/app/features/home/widgetLayout.ts` byte for byte — 287c564a (before task 98) and
// c17284ec (task 98's "1:" with the own card, the reader this change replaces). Kept as .txt so
// they are never part of the product's module graph; copied to a temporary .ts to be loaded here.
// They import nothing, so each runs alone. The temporary folder is removed once loaded.
let oldDir = "";
async function oldReader(sha: string) {
  const dir = mkdtempSync(join(tmpdir(), "home-old-reader-"));
  oldDir = dir;
  const to = join(dir, `widgetLayout.${sha}.ts`);
  copyFileSync(fileURLToPath(new URL(`./fixtures/widgetLayout.${sha}.ts.txt`, import.meta.url)), to);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an old module loaded at run time: its types are its own
    return (await import(pathToFileURL(to).href)) as any;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ids = (l: HomeLayout) => l.map((p) => (p.hidden ? `-${p.id}` : p.id));
const all = () => true;
const get = (l: HomeLayout, id: HomeWidgetId) => l.find((p) => p.id === id)!;

test("the product's layout: the own card first, one column; status two columns beside it; Here now in the tray", () => {
  assert.deepEqual(ids(productLayout()), ["me", "status", "vods", "threads", "highlights", "boards", "news", "-here"]);
  assert.equal(get(productLayout(), "me").w, 1);
  assert.equal(get(productLayout(), "status").w, 2);
  assert.ok(productLayout().every((p) => !p.folded && p.h === null));
  assert.equal(serializeLayout(productLayout()), "2:me,status,vods,threads,highlights,boards,news,-here");
  assert.deepEqual(resolveLayout(null, null), productLayout());
});

test("2: round trip — what is written reads back, and a second serialize writes the same string", () => {
  let l = productLayout();
  l = setSize(l, "threads", 2, 7);
  l = setSize(l, "news", "f", 4);
  l = setSize(l, "me", 3, null);
  l = setFolded(l, "vods", true);
  l = setOption(l, "me", "s", true);
  l = setChoice(l, "threads", "o", "r");
  l = setChoice(l, "news", "f", shortId("https://example.org/feed.xml"));
  l = moveTo(l, "news", "status", "before");
  const s = serializeLayout(l);
  assert.equal(s, `2:me.w3.s1,news.wf.h4.f=${shortId("https://example.org/feed.xml")},status,vods.F,threads.w2.h7.o=r,highlights,boards,-here`);
  assert.deepEqual(parseLayout(s), l);
  assert.equal(serializeLayout(parseLayout(s)!), s);
});

test("Review Focus 1: a 2: string this code did not write — the readable parts apply, the rest drops token by token", () => {
  const l = parseLayout("2:radio,news.w9.h0.zz.p0.x=1,threads.w4.h99.o=q,vods.h1,boards.w3,news.wf,7,me.h5,status.h3.F")!;
  assert.deepEqual(ids(l), ["news", "threads", "vods", "boards", "me", "status"], "unknown ids drop; a repeated id keeps its first place");
  const news = get(l, "news");
  assert.equal(news.w, 1, "w9 is not a width");
  assert.equal(news.h, null, "h0 is not a height");
  assert.equal(optionOn(news, "p"), false, "the readable switch still applied");
  assert.deepEqual(Object.keys(news.opts), ["p"], "an unknown part and an unknown choice add nothing");
  const threads = get(l, "threads");
  assert.equal(threads.w, 1, "w4: no such saved width (the whole line is f)");
  assert.equal(threads.h, null, "h99 is past the limit");
  assert.equal(choiceOf(threads, "o"), "a", "a sort it does not know = the default");
  assert.equal(get(l, "vods").h, 3, "a height under the card's smallest reads as its smallest");
  assert.equal(get(l, "boards").w, 3);
  assert.equal(get(l, "me").h, 6, "the own card takes a height (task 6), never under its smallest (6 rows: its banner, name, account row and footer)");
  assert.equal(get(l, "status").h, null, "a card without a list takes none");
  assert.equal(get(l, "status").folded, true);
  // And Home still draws: every card once.
  assert.equal(new Set(ids(resolveLayout(null, "2:radio,news.w9.h0,news,threads.h99"))).size, WIDGETS.length);
});

test("nothing stored, or a format it does not know: the product's layout", () => {
  for (const raw of [null, undefined, "", "garbage", "[\"news\"]", "{\"v\":1}", "3:news", "1:", "2:"]) {
    assert.equal(parseLayout(raw), null, String(raw));
    assert.deepEqual(resolveLayout(null, raw), productLayout(), String(raw));
  }
});

test("1: widths convert — 1 → 1 column, 2 → 2, f → the whole line, s (the own card beside the cards) → first and 1 wide", () => {
  const l = parseLayout("1:news.w2,status.w1,vods.wf,me.ws,threads")!;
  assert.deepEqual(ids(l), ["me", "news", "status", "vods", "threads"], "the own card beside the cards reads first");
  assert.deepEqual(l.map((p) => p.w), [1, 2, 1, "f", 1]);
  assert.equal(get(parseLayout("1:status")!, "status").w, 2, "a 1: status card with no width followed the default then, and follows the new one now");
  assert.deepEqual(get(parseLayout("1:status,me,news")!, "me"), { id: "me", w: 1, h: null, hidden: false, folded: false, opts: {} },
    "a 1: own card with no width sat beside the cards (its default there): first, one column");
  assert.deepEqual(ids(parseLayout("1:status,me,news")!), ["me", "status", "news"]);
  assert.deepEqual(ids(parseLayout("1:status,me.w2,news")!), ["status", "me", "news"], "placed among the cards, it keeps its place");
  assert.equal(get(parseLayout("1:news.ws")!, "news").w, 1, "beside the cards was the own card's only");
});

test("1: list lengths convert to the rows that show the same number of lines (cardRows.ts); the default length stays the default", () => {
  const exact: [string, Placement][] = [
    ["threads.rs", { id: "threads", w: 1, h: 3, hidden: false, folded: false, opts: {} }],
    ["threads.rm", { id: "threads", w: 1, h: null, hidden: false, folded: false, opts: {} }],
    ["threads.rl", { id: "threads", w: 1, h: 7, hidden: false, folded: false, opts: {} }],
    ["threads.rs.t0", { id: "threads", w: 1, h: 2, hidden: false, folded: false, opts: { t: "0" } }],
    ["news.rs", { id: "news", w: 1, h: 4, hidden: false, folded: false, opts: {} }],
    ["news.rl", { id: "news", w: 1, h: 10, hidden: false, folded: false, opts: {} }],
    ["highlights.rs", { id: "highlights", w: 1, h: 4, hidden: false, folded: false, opts: {} }],
    ["boards.rs", { id: "boards", w: 1, h: 3, hidden: false, folded: false, opts: {} }],
    ["boards.rm", { id: "boards", w: 1, h: 4, hidden: false, folded: false, opts: {} }],
    ["boards.rl", { id: "boards", w: 1, h: null, hidden: false, folded: false, opts: {} }],
    ["vods.rs", { id: "vods", w: 1, h: 3, hidden: false, folded: false, opts: {} }],
    ["vods.rm", { id: "vods", w: 1, h: 5, hidden: false, folded: false, opts: {} }],
    ["status.rl", { id: "status", w: 2, h: null, hidden: false, folded: false, opts: {} }],
    ["-news.w2.rs.F.p0.d0", { id: "news", w: 2, h: 3, hidden: true, folded: true, opts: { p: "0", d: "0" } }],
  ];
  for (const [tok, want] of exact) assert.deepEqual(parseLayout(`1:${tok}`)![0], want, tok);
});

test("reading never rewrites: a 1: layout stays 1: in storage until an edit writes 2:", () => {
  const raw = "1:news.w2,status,vods.rs,threads,-boards,highlights.d0";
  const before = raw;
  resolveLayout(raw, raw);
  parseLayout(raw);
  assert.equal(raw, before);
  assert.ok(serializeLayout(resolveLayout(null, raw)).startsWith("2:"), "only an edit's serialize writes, and it writes 2:");
});

test("the worst case — every card hidden, folded, a size off its default, every switch flipped and every choice made — fits a synced setting (256)", () => {
  let l = productLayout();
  for (const w of WIDGETS) {
    l = setSize(l, w.id, 3, w.list ? 40 : null);
    for (const o of w.options) l = setOption(l, w.id, o.key, !o.on);
    for (const c of w.choices) l = setChoice(l, w.id, c.key, c.free ? "zzzzzz" : c.values[c.values.length - 1]!.v);
    l = hideWidget(l, w.id);
    l = setFolded(l, w.id, true);
  }
  const s = serializeLayout(l);
  const toks = s.slice(2).split(",");
  assert.equal(toks.length, WIDGETS.length, "vacuity: every card is in it");
  assert.ok(toks.every((t) => t.startsWith("-") && t.includes(".F") && t.includes(".w3")), "vacuity: every card hidden, folded, 3 wide");
  assert.ok(s.includes(".o=r") && s.includes(".f=zzzzzz") && s.includes(".h40"), "vacuity: choices and heights written");
  assert.ok(s.length <= 256, `${s.length}: ${s}`);
  assert.deepEqual(resolveLayout(null, s), l, "and it reads back");
});

test("setSize: whole line is its own value; a height only for a list card, never under its smallest; the default rows store nothing", () => {
  const l = productLayout();
  assert.equal(get(setSize(l, "threads", "f", 5), "threads").w, "f");
  assert.equal(get(setSize(l, "threads", 2, 1), "threads").h, 2, "stops at the smallest");
  assert.equal(get(setSize(l, "status", 2, 9), "status").h, null, "a card without a list has no height of its own");
  assert.equal(get(setSize(l, "threads", 1, 4), "threads").h, null, "4 rows is threads' default: nothing stored");
  assert.equal(get(setSize(l, "vods", 1, 5), "vods").h, 5, "VODs keep a chosen height: their default is a shape per column count");
  assert.deepEqual(setSize(l, "news", 4 as never, 5), l, "no such width");
  assert.equal(serializeLayout(setSize(setSize(l, "news", 2, 7), "news", 2, 7)), serializeLayout(setSize(l, "news", 2, 7)), "retry: the same size twice changes nothing more");
});

test("choices: a fixed value or a 6-character id where the choice takes one; anything else changes nothing; the default stores nothing", () => {
  const l = productLayout();
  assert.equal(choiceOf(get(setChoice(l, "threads", "o", "n"), "threads"), "o"), "n");
  assert.deepEqual(setChoice(l, "threads", "o", "zz"), l);
  assert.deepEqual(setChoice(l, "threads", "o", "Bad!"), l);
  assert.deepEqual(setChoice(l, "status", "o", "n"), l, "a card without that choice");
  assert.deepEqual(get(setChoice(setChoice(l, "threads", "o", "n"), "threads", "o", "a"), "threads").opts, {}, "back to the default");
  assert.equal(choiceOf(get(setChoice(l, "news", "f", "abc123"), "news"), "f"), "abc123");
  assert.deepEqual(setChoice(l, "news", "f", "abc"), l, "an id is 6 characters");
  assert.equal(choiceOf(get(l, "news"), "f"), "all");
});

test("shortId: 6 characters of [a-z0-9], stable, and different for different ids", () => {
  const a = shortId("!roomA:example.org"), b = shortId("!roomB:example.org");
  assert.match(a, /^[a-z0-9]{6}$/);
  assert.equal(a, shortId("!roomA:example.org"));
  assert.notEqual(a, b);
  assert.equal(shortId(""), "0ztntf"); // FNV-1a's offset basis 0x811c9dc5 in base 36, padded to 7, first 6
});

test("the own card's section folds are its switches: stats and status open, the account half folded — as Home's own card always drew it", () => {
  const me = get(productLayout(), "me");
  assert.deepEqual([optionOn(me, "t"), optionOn(me, "s"), optionOn(me, "a")], [false, false, true]);
  const l = setOption(setOption(productLayout(), "me", "t", true), "me", "a", false);
  assert.equal(serializeLayout(l).split(",")[0], "2:me.t1.a0");
  assert.deepEqual(resolveLayout(null, serializeLayout(l)), l);
});

test("the readers from before: a 2: string on the reader live today draws its own default and breaks nothing; their strings read here", async () => {
  const now = serializeLayout(setSize(moveTo(productLayout(), "news", "status", "before"), "news", 2, 7));
  const prev = await oldReader("c17284ec");
  assert.ok(oldDir !== "" && !existsSync(oldDir), "the temporary copy's folder is gone once it is loaded");
  assert.equal(prev.parseLayout(now), null, "2: is not its format: it draws its product layout");
  assert.deepEqual(prev.resolveLayout(null, now), prev.productLayout());
  // Its own strings read here with the same order and widths.
  const then = prev.serializeLayout(prev.setRows(prev.setWidth(prev.moveTo(prev.productLayout(), "news", "status", "before"), "news", "2"), "threads", "l"));
  assert.equal(then, "1:me,news.w2,status,vods,threads.rl,highlights,boards,-here");
  const here = resolveLayout(null, then);
  assert.deepEqual(ids(here), ["me", "news", "status", "vods", "threads", "highlights", "boards", "-here"]);
  assert.deepEqual([get(here, "me").w, get(here, "news").w, get(here, "threads").h], [1, 2, 7]);
  const older = await oldReader("287c564a");
  const t98 = older.serializeLayout(older.setWidth(older.productLayout(), "news", "f"));
  assert.deepEqual(ids(resolveLayout(null, t98)).slice(0, 3), ["me", "status", "vods"], "before task 98 (no own card): it lands first, as it sat beside the cards");
  assert.equal(get(resolveLayout(null, t98), "news").w, "f");
});

test("the site's layout sits under the person's; a 1: site layer and a 2: person merge", () => {
  const site = "1:status,news.w2,vods,threads,-boards";
  assert.deepEqual(ids(resolveLayout(site, null)), ["me", "status", "news", "-here", "vods", "threads", "highlights", "-boards"]);
  const r = resolveLayout(site, "2:boards.h5,status");
  assert.equal(r[1]!.id, "boards");
  assert.equal(r[1]!.hidden, false, "the person brought back what the site hid (defaults, not restrictions)");
  assert.equal(get(r, "news").w, 2, "what the person never touched comes from the site");
  assert.equal(get(r, "boards").h, 5);
});

test("a widget added after a layout was saved lands after its product neighbour, not at the end", () => {
  assert.deepEqual(ids(resolveLayout(null, "2:news,threads,vods,status,boards,here")), ["me", "news", "threads", "highlights", "vods", "status", "boards", "here"]);
});

test("Review Focus 2 (model side): a widget not shown keeps its place in the layout but is not in the flow", () => {
  const off = (id: HomeWidgetId) => id !== "boards";
  const l = resolveLayout(null, "2:boards.wf,news,vods");
  assert.ok(!flowOf(l, off).some((p) => p.id === "boards"));
  assert.deepEqual(ids(l).slice(0, 3), ["me", "status", "boards"]);
  assert.equal(flowOf(l, all)[2]!.id, "boards", "switched back on: where the person put it, after the own card and status");
});

test("signed out the own card is the sign-in card, and it is never closed", () => {
  const closed = hideWidget(productLayout(), "me");
  assert.ok(!flowOf(closed, all).some((p) => p.id === "me"));
  assert.equal(flowOf(signInKept(closed), all)[0]!.id, "me");
});

test("moves count only the cards on screen, the own card among them; moving never changes a size", () => {
  const l = setSize(productLayout(), "news", 3, 8);
  assert.deepEqual(positionOf(l, "status", all), { at: 2, of: 7 });
  assert.deepEqual(ids(moveBy(l, "me", 1, all)).slice(0, 2), ["status", "me"]);
  assert.deepEqual(ids(moveToEnd(l, "news", "first", all)).slice(0, 2), ["news", "me"]);
  assert.deepEqual(get(moveToEnd(l, "news", "first", all), "news"), get(l, "news"));
  const shown = (id: HomeWidgetId) => id !== "threads";
  const h = moveBy(hideWidget(l, "highlights"), "boards", -1, shown);
  assert.deepEqual(ids(h).filter((x) => !x.startsWith("-") && x !== "threads"), ["me", "status", "boards", "vods", "news"]);
});

test("restart: written = read back; retry: repeating an edit changes nothing more", () => {
  let l = productLayout();
  l = setSize(l, "news", 2, 6);
  l = setOption(l, "vods", "p", false);
  l = hideWidget(l, "boards");
  l = addWidget(l, "here", all);
  l = setChoice(l, "threads", "o", "n");
  const s = serializeLayout(l);
  assert.deepEqual(resolveLayout(null, s), l);
  assert.equal(serializeLayout(resolveLayout(null, s)), s);
  const twice: [HomeLayout, HomeLayout][] = [
    [setOption(l, "news", "p", false), setOption(setOption(l, "news", "p", false), "news", "p", false)],
    [hideWidget(l, "news"), hideWidget(hideWidget(l, "news"), "news")],
    [setChoice(l, "news", "f", "abc123"), setChoice(setChoice(l, "news", "f", "abc123"), "news", "f", "abc123")],
    [moveTo(l, "news", "vods", "after"), moveTo(moveTo(l, "news", "vods", "after"), "news", "vods", "after")],
  ];
  for (const [a, b] of twice) assert.equal(serializeLayout(a), serializeLayout(b));
});

test("a person with nothing stored sees the site's layout exactly", () => {
  const site = "2:news,status.w1,-vods";
  assert.deepEqual(resolveLayout(site, null), resolveLayout(null, site));
});

// ── Task 7: what the layout asks the server for ─────────────────────────────────────────────
test("the choices ride the request: the layout's sort, forum and source; the defaults ask nothing; a query reads back value by value; an unknown forum or feed is the default", () => {
  assert.deepEqual(homeChoicesOf(productLayout()), DEFAULT_CHOICES);
  assert.equal(choicesQuery(DEFAULT_CHOICES), "");
  const forum = shortId("!forum:example.org"), feed = shortId("7");
  let l = setChoice(setChoice(productLayout(), "threads", "o", "r"), "threads", "f", forum);
  l = setChoice(l, "news", "f", feed);
  const c = homeChoicesOf(l);
  assert.deepEqual(c, { sort: "r", forum, source: feed });
  assert.equal(choicesQuery(c), `?to=r&tf=${forum}&nf=${feed}`);
  assert.deepEqual(choicesFromQuery(new URLSearchParams(choicesQuery(c))), c, "written = read back");
  assert.deepEqual(choicesFromQuery(new URLSearchParams("to=zz&tf=TOOLONGX&nf=ab")), DEFAULT_CHOICES, "junk: the defaults, value by value");
  assert.deepEqual(homeChoicesOf(hideWidget(l, "threads")), { ...DEFAULT_CHOICES, source: feed }, "a hidden card asks nothing");
  assert.deepEqual(choicesKnown(c, [{ id: forum }], []), { sort: "r", forum, source: "all" }, "a feed the install does not have: all");
  assert.deepEqual(choicesKnown(c, [], [{ id: feed }]), { sort: "r", forum: "all", source: feed });
});
