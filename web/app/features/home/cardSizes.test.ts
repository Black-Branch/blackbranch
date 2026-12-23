// How tall a card is in grid rows, and what a list shows at a size (cardSizes.ts over cardRows.ts).
// The row and line heights are cardRows.ts's, each named after the token that makes it: a row is
// one card frame + one title line (46 px at 100 % text) and the gap after it 12 (a pitch of 58); a
// thread line 36 + gap-1.5; a news, VOD or highlight line 56 + gap-2 (a picture 48 beside it); a
// Leaderboard row 24 under its 58 px header. The numbers below follow from those terms.
// Run: node --test app/features/home/cardSizes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { linesFor, drawnH, clampSize, SIGN_IN_ROWS, VODS_BIG_ROWS } from "./cardSizes.ts";
import { productLayout, setOption, setSize, setFolded, widgetDef, type HomeLayout, type HomeWidgetId } from "./widgetLayout.ts";
import { ROW_PX, GAP_PX, PITCH_PX } from "./cardRows.ts";

const IN = { signedIn: true, statusLines: 2 };
const card = (l: HomeLayout, id: HomeWidgetId) => l.find((p) => p.id === id)!;
const at = (id: HomeWidgetId, rows: number, opts: Record<string, boolean> = {}) => {
  let l = productLayout();
  for (const [k, v] of Object.entries(opts)) l = setOption(l, id, k, v);
  l = setSize(l, id, 1, rows); // after the switches: a size equal to the card's default stores nothing
  return linesFor(card(l, id), IN, 2);
};

test("the row is a folded card: frame (24 + 2) + a title line (20) = 46; with the 12 px gap a pitch of 58", () => {
  assert.deepEqual([ROW_PX, GAP_PX, PITCH_PX], [46, 12, 58]);
});

test("Active threads: whole lines at its smallest, its default and 12 rows — title, details and pictures on and off", () => {
  assert.deepEqual([2, 4, 12].map((r) => at("threads", r)), [1, 4, 15]);
  assert.deepEqual([2, 4, 12].map((r) => at("threads", r, { d: false })), [1, 4, 15], "a picture (36) holds the line at the details' height");
  assert.deepEqual([2, 4, 12].map((r) => at("threads", r, { d: false, p: false })), [2, 6, 24]);
  assert.deepEqual([2, 4, 12].map((r) => at("threads", r, { t: false })), [2, 4, 15]);
  assert.equal(linesFor(card(productLayout(), "threads"), IN, 2), 4, "no height chosen: its 4 lines");
});

test("News: pictures on and off, details on and off, title off", () => {
  assert.deepEqual([3, 6, 12].map((r) => at("news", r)), [1, 4, 9]);
  assert.deepEqual([3, 6, 12].map((r) => at("news", r, { p: false, d: false })), [2, 6, 13]);
  assert.deepEqual([3, 12].map((r) => at("news", r, { d: false })), [2, 11], "a picture (48) is taller than a headline alone (40)");
  assert.deepEqual([3, 12].map((r) => at("news", r, { t: false })), [2, 10]);
});

test("Highlights and Latest VODs: two-line text and a line under it; VODs' still is shorter than the text", () => {
  assert.deepEqual([3, 6, 12].map((r) => at("highlights", r)), [1, 4, 9]);
  assert.deepEqual([3, 6, 12].map((r) => at("highlights", r, { d: false })), [2, 6, 13]);
  assert.deepEqual([3, 6, 12].map((r) => at("vods", r)), [1, 4, 9]);
  assert.deepEqual([3, 12].map((r) => at("vods", r, { p: false, t: false })), [2, 10]);
});

test("Leaderboard: rows under its own header, with and without its board chips", () => {
  assert.deepEqual([3, 6, 12].map((r) => at("boards", r)), [3, 10, 25]);
  assert.deepEqual([3, 12].map((r) => at("boards", r, { c: false })), [4, 26]);
  assert.equal(linesFor(card(productLayout(), "boards"), IN, 2), 10, "no height chosen: today's ten");
});

test("a list never shows fewer than one line", () => {
  assert.equal(linesFor(card(setSize(productLayout(), "news", 1, 3), "news"), IN, 2), 1);
});

test("drawnH: a folded card is one row; a list card its rows; VODs with no height chosen: one big still on one column, three lines on more", () => {
  const l = setFolded(setSize(productLayout(), "news", 2, 9), "threads", true);
  assert.equal(drawnH(card(l, "threads"), IN, 3), 1);
  assert.equal(drawnH(card(l, "news"), IN, 3), 9);
  assert.equal(drawnH(card(l, "highlights"), IN, 3), 6, "its default: the rows for 4 lines");
  assert.equal(drawnH(card(l, "vods"), IN, 1), VODS_BIG_ROWS);
  assert.equal(drawnH(card(l, "vods"), IN, 2), 5, "the rows for 3 lines");
  assert.equal(linesFor(card(l, "vods"), IN, 1), 1);
  assert.equal(linesFor(card(l, "vods"), IN, 4), 3);
});

test("drawnH: What's going on and Here now have the height their content needs and ignore a saved height", () => {
  const l = productLayout();
  const status = { ...card(l, "status"), h: 12 };
  assert.equal(drawnH(status, { signedIn: true, statusLines: 1 }, 4), 2);
  assert.equal(drawnH(status, { signedIn: true, statusLines: 4 }, 4), 3);
  assert.equal(drawnH({ ...card(l, "here"), h: 9 }, IN, 4), 2);
});

test("drawnH: signed out the own card is the sign-in card, with its own fixed height", () => {
  const me = { ...card(productLayout(), "me"), h: 12 };
  assert.equal(drawnH(me, { signedIn: false, statusLines: 1 }, 4), SIGN_IN_ROWS);
  assert.equal(drawnH({ ...me, folded: true }, { signedIn: false, statusLines: 1 }, 4), 1);
});

test("clampSize: stops at the card's smallest; reaching the last column is the whole line; a card without a list keeps no height", () => {
  assert.deepEqual(clampSize("threads", 4, 1, 4), { w: "f", h: widgetDef("threads").minH });
  assert.deepEqual(clampSize("news", 2, 50, 4), { w: 2, h: 40 });
  assert.deepEqual(clampSize("news", 0, 5, 3), { w: 1, h: 5 });
  assert.deepEqual(clampSize("news", 3, 5, 3), { w: "f", h: 5 });
  assert.deepEqual(clampSize("status", 2, 9, 4), { w: 2, h: null });
  assert.deepEqual(clampSize("news", 1, 7, 1, 3), { w: 3, h: 7 }, "on one column a card has a height only: its width stays what was saved");
});

// ── the own card (plan task 6) ──────────────────────────────────────────────────────────────
const { meSections } = await import("./cardSizes.ts");
const { meRows, ME_MIN_ROWS } = await import("./cardRows.ts");
type Shape = ReturnType<typeof meSections>;
const word = (s: Shape) => `${s.stats ? "S" : "-"}${s.status ? "T" : "-"}${s.account[0]}`;
const me = (folds: { t?: boolean; s?: boolean; a?: boolean }, h: number | null = null) => {
  let l = productLayout();
  for (const [k, v] of Object.entries(folds)) l = setOption(l, "me", k, v!);
  return card(setSize(l, "me", 1, h), "me");
};
const FOLDS = [false, true].flatMap((t) => [false, true].flatMap((s) => [false, true].map((a) => ({ t, s, a }))));

test("the own card's rows: its smallest is banner, picture, name and footer; with everything open it is the most", () => {
  // After the review: the account's first row (its "more", Settings and Sign out behind it) stays
  // at every size, so its smallest is banner, picture, name, that row and the footer.
  assert.equal(ME_MIN_ROWS, meRows({ stats: false, status: false, account: "half" }));
  assert.equal(widgetDef("me").minH, ME_MIN_ROWS);
  assert.equal(widgetDef("me").sized, true, "the own card takes a height from the person");
  assert.ok(meRows({ stats: true, status: true, account: "open" }) > meRows({ stats: true, status: true, account: "half" }));
  assert.ok(meRows({ stats: true, status: true, account: "half" }, true) < meRows({ stats: true, status: true, account: "half" }), "wide: stats and status side by side, fewer rows");
});

test("meSections, no height chosen: exactly the person's folds (t stats, s status, a account half), for every combination; the default is the account half folded", () => {
  for (const f of FOLDS) {
    assert.deepEqual(meSections(me(f), null), { stats: !f.t, status: !f.s, account: f.a ? "half" : "open" }, JSON.stringify(f));
  }
  assert.equal(word(meSections(card(productLayout(), "me"), null)), "STh", "today's own card: the account rows behind one row");
});

test("meSections by size: shorter → the lowest give way first (account open → half, then status, then stats; the account's first row never goes); taller → they open again, highest first; it always fits", () => {
  const all = { stats: true, status: true, account: "open" as const };
  const order = ["--h", "S-h", "STh", "STo"];
  // From all open, every height from the smallest up: the shape steps through the order and fits.
  const open = me({ a: false });
  let last = -1;
  for (let r = ME_MIN_ROWS; r <= meRows(all); r++) {
    const s = meSections(open, r);
    const i = order.indexOf(word(s));
    assert.ok(i >= 0, `rows ${r}: ${word(s)} is a step of the order`);
    assert.ok(i >= last, `rows ${r}: never smaller than at fewer rows`);
    assert.ok(meRows(s) <= r, `rows ${r}: ${word(s)} fits`);
    last = i;
  }
  assert.equal(word(meSections(open, meRows(all))), "STo");
  assert.equal(word(meSections(open, meRows({ stats: true, status: true, account: "half" }))), "STh", "account half first");
  const least = meSections(open, ME_MIN_ROWS);
  assert.equal(least.account, "half", "at its smallest: the account's first row stays — never without a way to Settings and Sign out");
  assert.ok(meRows(least) <= ME_MIN_ROWS, `and it fits: ${word(least)}`);
  for (let r = 1; r < ME_MIN_ROWS; r++) assert.notEqual(meSections(open, r).account, "none", `rows ${r}: the account row stays`);
  // The person folded stats and status; a taller card opens them again, stats first.
  const folded = me({ t: true, s: true, a: true });
  assert.equal(word(meSections(folded, meRows({ stats: false, status: false, account: "half" }))), "--h");
  assert.equal(word(meSections(folded, meRows({ stats: true, status: false, account: "half" }))), "S-h", "a little taller: stats opens");
});

test("drawnH of the own card: no height = its folded sections' rows (wide when it spans the whole line); a saved height between its smallest and all open; signed out the sign-in card's own rows", () => {
  const def0 = card(productLayout(), "me");
  assert.equal(drawnH(def0, IN, 4), meRows({ stats: true, status: true, account: "half" }));
  assert.equal(drawnH(setSize(productLayout(), "me", "f", null).find((p) => p.id === "me")!, IN, 4), meRows({ stats: true, status: true, account: "half" }, true), "the whole line: side by side");
  assert.equal(drawnH(def0, IN, 1), meRows({ stats: true, status: true, account: "half" }), "one column is never 'wide'");
  assert.equal(drawnH(me({}, 6), IN, 4), 6);
  assert.equal(drawnH(me({}, 40), IN, 4), meRows({ stats: true, status: true, account: "open" }), "never taller than all open");
  assert.equal(drawnH(me({}, 6), { signedIn: false, statusLines: 1 }, 4), SIGN_IN_ROWS, "the sign-in card ignores a saved height");
  assert.equal(drawnH(def0, { ...IN, editing: true }, 4), drawnH(def0, IN, 4) + 1, "in Edit layout it wears a frame and its controls: one row more");
  assert.equal(drawnH(def0, { signedIn: false, statusLines: 1, editing: true }, 4), SIGN_IN_ROWS, "the sign-in card already has its frame");
  assert.deepEqual(clampSize("me", 1, 99, 4), { w: 1, h: meRows({ stats: true, status: true, account: "open" }) });
  assert.deepEqual(clampSize("me", 1, 1, 4), { w: 1, h: ME_MIN_ROWS });
});


test("third review F5 (the sign-in card too): its rows hold at the smallest, the default and the largest page text size — the frame, its button (40, 64 where it wraps: its text does not follow the page size) and the gaps fixed; the first list line held at two lines (line-clamp-2: 40 px × the size), the others at one (truncate), About · Privacy one text-xs line — 4 rows, 5 with the platforms line, at every size", async () => {
  const { signInRows, SIGN_IN_PARTS: P, PAGE_SCALES, ROW_FIXED, ROW_TEXT, ME_SLACK } = await import("./cardRows.ts");
  for (const marks of [false, true]) for (const s of PAGE_SCALES) {
    const content = P.base.f + P.base.t * s + (marks ? P.marks.f + P.marks.t * s : 0);
    const cell = signInRows(marks) * (ROW_FIXED + ROW_TEXT * s + 12) - 12;
    assert.ok(cell - content >= ME_SLACK, `marks ${marks} at ${s * 100} %: ${Math.round(cell - content)} px of slack`);
  }
  assert.deepEqual([P.base, P.marks], [{ f: 26 + 64 + 8 + 4 + 6 + 12, t: 40 + 20 + 16 }, { f: 6 + 4 + 16, t: 20 }], "the parts, from the classes (cardRows.classes.test.ts)");
  assert.deepEqual([signInRows(false), signInRows(true)], [4, 5], "the same rows as before the review: no row added at 100 %");
  assert.equal(drawnH(card(productLayout(), "me"), { signedIn: false, statusLines: 1, signInMarks: true }, 4), signInRows(true));
});


// ── after the third review (F5): the count holds at every page text size ────────────────────
// The row is 26 px that never scale (p-3 twice + the border) + 20 px of text-sm line that scale
// with the page's text size (Text › Pages, 80 – 200 %), + the 12 px gap. Each part of the own card
// is the same kind of sum — a fixed part + text that scales — measured on the pair at 80, 100 and
// 200 % (round8/task-102-logs/parts-probe.log): the count takes the rows the WORST size needs, and
// keeps at least SLACK px real.
test("F5: the own card's rows fit at the smallest, the default and the largest page text size, with real slack", async () => {
  const { meRows, ME_PARTS, PAGE_SCALES, ROW_FIXED, ROW_TEXT, ME_SLACK } = await import("./cardRows.ts");
  assert.deepEqual(PAGE_SCALES, [0.8, 1, 2], "Text › Pages runs from 80 to 200 % (settingsRegistry pct10(…, 8, 20))");
  const at = (p: { f: number; t: number }, s: number) => p.f + p.t * s;
  const shapes = [
    { stats: true, status: true, account: "half" as const }, { stats: false, status: true, account: "half" as const },
    { stats: false, status: false, account: "half" as const }, { stats: true, status: true, account: "open" as const },
  ];
  for (const shape of shapes) for (const extra of [0, 2]) for (const wide of [false, true]) {
    const n = meRows(shape, wide, extra);
    for (const s of PAGE_SCALES) {
      const st = shape.stats ? ME_PARTS.stats : ME_PARTS.statsFolded, su = shape.status ? ME_PARTS.status : ME_PARTS.statusFolded;
      // The custom status field's line: text-xs on a computer, never under 16 px text on a phone
      // (globals.css --field-text-min, the iOS zoom guard): 21.33 px whatever the page size.
      const sus = at(su, s) + (shape.status ? Math.max(16 * s, 64 / 3) : 0);
      const mid = wide ? Math.max(at(st, s), sus) : at(st, s) + sus;
      const acc = shape.account === "open" ? at(ME_PARTS.half, s) + (8 + extra) * at(ME_PARTS.row, s) : at(ME_PARTS.half, s);
      const content: number = at(ME_PARTS.head, s) + at(ME_PARTS.bio, s) + mid + acc + at(ME_PARTS.foot, s);
      const cell: number = n * (ROW_FIXED + ROW_TEXT * s + 12) - 12;
      assert.ok(cell - content >= ME_SLACK, `${JSON.stringify(shape)} wide=${wide} extra=${extra} at ${s * 100} %: ${Math.round(cell - content)} px of slack (≥ ${ME_SLACK})`);
    }
  }
});

test("F5: the parts add up to what the pair measured, at each page text size (the default shape, bio and read line in): 412 px at 80 %, 427.4 at 100 %, 620.9 at 200 % (the children measured, the banner at its Home base 72, + the card body's own pb-2, 8)", async () => {
  const { ME_PARTS: P } = await import("./cardRows.ts");
  const sum = (s: number) => [P.head, P.bio, P.stats, P.status, P.half, P.foot].reduce((n, p) => n + p.f + p.t * s, 0) + 16 * s;
  // parts-probe.log: banner 80 (its base) + 24 + name block + stats|status + account + footer.
  for (const [s, measured] of [[0.8, 72 + 24 + 65.9 + 156.7 + 41 + 21.2 + 8], [1, 72 + 24 + 78.9 + 176 + 44 + 24.5 + 8], [2, 72 + 24 + 143.9 + 272 + 60 + 41 + 8]] as const) {
    assert.ok(Math.abs(sum(s) - measured) <= 1, `at ${s * 100} %: counted ${sum(s).toFixed(1)} vs measured ${measured.toFixed(1)}`);
  }
});

// ── after the lead's look on the i- shots: what the card really draws, when it is known ──────
test("the lead's look 1: with the card's facts known (bio, read line, page text size) the own card is counted at them — the banner within one row unit of its base; unknown, every one is assumed (nothing ever cut)", async () => {
  const { meRows, ME_PARTS: P, ROW_FIXED, ROW_TEXT, ME_SLACK, ME_ASSUMED } = await import("./cardRows.ts");
  assert.deepEqual(ME_ASSUMED, { bio: true, read: true, scale: null });
  const at = (p: { f: number; t: number }, s: number) => p.f + p.t * s;
  const shape = { stats: true, status: true, account: "half" as const };
  for (const bio of [true, false]) for (const read of [true, false]) for (const scale of [0.8, 1, 2]) {
    const n = meRows(shape, false, 0, { bio, read, scale });
    const content = at(P.head, scale) + (bio ? at(P.bio, scale) : 0) + at(read ? P.stats : P.statsNoRead, scale)
      + at(P.status, scale) + Math.max(16 * scale, 64 / 3) + at(P.half, scale) + at(P.foot, scale);
    const pitch = ROW_FIXED + ROW_TEXT * scale + 12;
    const rest = n * pitch - 12 - content;
    assert.ok(rest >= ME_SLACK && rest < ME_SLACK + pitch, `bio ${bio} read ${read} at ${scale * 100} %: ${rest.toFixed(1)} px left, within one row unit`);
  }
  assert.ok(meRows(shape) >= meRows(shape, false, 0, { bio: true, read: true, scale: 2 }), "unknown: the worst is assumed");
  assert.deepEqual(P.statsNoRead, { f: 14, t: 16.5 }, "stats without the read line (pt-2 8 + one text-xs leading-snug line 16.5 less)");
});

test("the lead's look 1: the banner's base on Home is 72 (min-h-18) — with the card's facts known, the banner is within one row unit of it in all four cases at 80 and 100 %, on a phone and a computer, and the no-lines card keeps 7 rows with real slack", async () => {
  const { meRows, ME_PARTS: P, ROW_FIXED, ROW_TEXT, ME_SLACK } = await import("./cardRows.ts");
  assert.equal(P.head.f, 105.9, "the banner's base 72 + the picture's step 24 + pt-2 + mt-0.5");
  assert.equal(ME_SLACK, 5);
  const at = (p: { f: number; t: number }, s: number) => p.f + p.t * s;
  const shape = { stats: true, status: true, account: "half" as const };
  for (const phoneField of [true, false]) for (const scale of [0.8, 1]) for (const bio of [true, false]) for (const read of [true, false]) {
    const n = meRows(shape, false, 0, { bio, read, scale, phoneField });
    const pitch = ROW_FIXED + ROW_TEXT * scale + 12;
    const content = at(P.head, scale) + (bio ? at(P.bio, scale) : 0) + at(read ? P.stats : P.statsNoRead, scale) + at(P.status, scale) + (phoneField ? 64 / 3 : 16 * scale) + at(P.half, scale) + at(P.foot, scale);
    const banner = 72 + (n * pitch - 12 - content);
    const tag = `${phoneField ? "phone" : "computer"} bio ${bio} read ${read} at ${scale * 100} %`;
    assert.ok(banner - 72 >= ME_SLACK && banner - 72 < pitch, `${tag}: banner ${banner.toFixed(1)} (base 72, one row ${pitch})`);
    if (!bio && !read) assert.equal(n, 7, `${tag}: 7 rows`);
  }
});
