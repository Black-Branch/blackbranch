import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../../lib/testTsx.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// The install values a build would inline, set BEFORE HomeView loads (installValues.ts reads them
// once). An install WITH a VOD playlist and its own Home lines; homeView.unconfigured.render.test.ts
// is the fresh install without them.
process.env.INSTALL_VALUES = JSON.stringify({
  "site.name": "Example Stream",
  "site.homeHeading": "Example heading",
  "site.homeIntro": "Example intro line.",
  "platform.youtube.vodPlaylist": "PLexampleexampleexample",
});
const { HomeView } = await import("./HomeView.tsx");
const { productLayout, setSize, moveTo, setOption, hideWidget, addWidget, setFolded } = await import("./widgetLayout.ts");
const order = (out: string) => [...out.matchAll(/data-widget="([a-z]+)"/g)].map((m) => m[1]);
// The cards this fixture shows besides the own card, in the product's order: nothing pinned yet
// (no Highlights), Here now in the tray.
const HOME_WIDGETS = productLayout().filter((p) => !p.hidden && p.id !== "highlights" && p.id !== "me").map((p) => ({ id: p.id, full: p.w === "f" }));

// The clock is the payload's own generatedAt (12:00Z below) — HomeView never reads Date.now().
const noop = () => {};
const base = {
  loading: false, error: false, active: false, variant: "grid" as const, selectedVodId: null,
  onPickVod: noop, onWatchCommunity: noop, onOpenNews: noop,
};
const data = {
  status: { live: false, viewers: null, community: null },
  lastStream: { startedAt: "2026-09-25T01:18:00.000Z", endedAt: "2026-09-25T09:00:00.000Z" },
  news: [
    { id: "n1", feedId: 1, feedTitle: "Feed", guid: "g1", title: "A headline", link: "https://x/1", summary: null, imageUrl: "https://img/1.jpg", publishedAt: "2026-09-25T11:00:00.000Z" },
    { id: "n2", feedId: 1, feedTitle: "Feed", guid: "g2", title: "No picture", link: null, summary: null, imageUrl: null, publishedAt: null },
  ],
  vods: [{ id: "v1", title: "Last night's replay", duration: "8:55:00", when: "1d ago" }],
  threads: [{ roomId: "!c", roomName: "Content", eventId: "$e", title: "Stream lead-up videos", replyCount: 1, lastTs: Date.parse("2026-09-25T11:30:00.000Z") }],
  boards: null,
  platforms: [],
  generatedAt: "2026-09-25T12:00:00.000Z",
};
const html = (p: Partial<Parameters<typeof HomeView>[0]>) =>
  renderToStaticMarkup(createElement(HomeView, { ...base, data, signedIn: false, ...p }));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("signed out: the pitch header, the sign-in column with its list and the marks of the platforms set up, and NO explainer line anywhere", () => {
  const out = html({ signedIn: false, data: { ...data, platforms: ["kick", "twitch", "patreon"] } as never });
  assert.match(out, /<h2 class="text-lg font-semibold text-strong">Example heading<\/h2><p class="text-sm text-secondary">Example intro line\.<\/p>/);
  assert.match(out, /href="\/auth\/signin"/);
  assert.match(out, /Sign in or create an account/);
  for (const line of ["End-to-end encrypted DMs and private channels", "Full cross-platform integration", "Fully customizable"]) {
    assert.match(out, new RegExp(esc(line)), line);
  }
  // The marks are the install's own, in the column's order — never one it has not set up.
  const marks = [...out.matchAll(/title="([A-Za-z]+)" class="inline-flex"/g)].map((m) => m[1]);
  assert.deepEqual(marks, ["Twitch", "Kick", "Patreon"]);
  assert.doesNotMatch(out, /text-blue-300/);
  assert.doesNotMatch(out, /Your card|this could be you/i);
});

test("no platform set up (or a body that does not say): no integration line and no marks — the rest of the list stays", () => {
  for (const platforms of [[], undefined, null]) {
    const out = html({ signedIn: false, data: { ...data, platforms } as never });
    assert.match(out, /End-to-end encrypted DMs and private channels/, "vacuity: the list rendered");
    assert.doesNotMatch(out, /Full cross-platform integration|data-home-marks/, JSON.stringify(platforms));
  }
});

test("the retired over-explaining phrases never come back", () => {
  const out = html({ signedIn: false });
  for (const s of ["Ad free", "Private data", "E2EE DMs and channels", "readable without an account", "One chat identity", "One account, linked", "What you get", "Encrypted direct messages", "Welcome to site.test", "Whether Casey is live", "Click one to", "Chat with everyone here", "Pick how your name looks"]) {
    assert.doesNotMatch(out, new RegExp(esc(s)), s);
  }
});

test("signed in: no header, no sign-in column (the card column is separate)", () => {
  const out = html({ signedIn: true });
  assert.doesNotMatch(out, /Example heading|<header/);
  assert.doesNotMatch(out, /href="\/auth\/signin"/);
});

test("status: offline reads the last stream in plain words; live reads LIVE and the count; community reads the name", () => {
  assert.match(html({}), /Offline/);
  assert.match(html({}), /Last stream ended 3h ago · ran 7h 42m/);
  const live = html({ data: { ...data, status: { live: true, viewers: 41, community: null } } });
  assert.match(live, /LIVE now/);
  assert.match(live, /41 watching/);
  const com = html({ data: { ...data, status: { live: false, viewers: null, community: { name: "cleo", avatarUrl: null }, playlist: true } } });
  assert.match(com, /cleo<\/span> is live on Featured/); // the name wears its own span
  assert.match(com, />Watch</);
});

// Task 65: "Offline" alone, with a featured streamer or the Featured videos ready to play, sent a
// newcomer away from a page that had something on. Each state says what is true, in the player's
// own word for that mode (Featured), and the Watch button is the way to it.
test("What's going on tells the truth in each state: live, offline with something on Featured, offline with nothing", () => {
  const card = (status: object) => {
    const out = html({ data: { ...data, status } as never });
    const at = out.indexOf('data-widget="status"');
    assert.ok(at >= 0, "the status card is on the page");
    return out.slice(at, out.indexOf("</section>", at));
  };
  const live = card({ live: true, viewers: 41, community: null, playlist: false });
  assert.match(live, /LIVE now/);
  assert.doesNotMatch(live, /Featured|>Watch</);

  const streamer = card({ live: false, viewers: null, community: { name: "cleo", avatarUrl: null }, playlist: true });
  assert.match(streamer, /Offline/);
  assert.match(streamer, /cleo<\/span> is live on Featured/);
  assert.doesNotMatch(streamer, /Featured videos/, "a live streamer is what Featured plays, not the videos");
  assert.equal((streamer.match(/>Watch</g) ?? []).length, 1);

  const videos = card({ live: false, viewers: null, community: null, playlist: true });
  assert.match(videos, /Offline/);
  assert.match(videos, /Featured videos<\/span> are on/);
  assert.equal((videos.match(/>Watch</g) ?? []).length, 1);

  const nothing = card({ live: false, viewers: null, community: null, playlist: false });
  assert.match(nothing, /Offline/);
  assert.match(nothing, /Last stream ended 3h ago/);
  assert.doesNotMatch(nothing, /Featured|>Watch</, "nothing to watch: no button that does nothing");
  // A body from before the field: read as no playlist.
  assert.doesNotMatch(card({ live: false, viewers: null, community: null }), /Featured|>Watch</);
});

test("empty lists and a dead loader are words, never a blank box", () => {
  const empty = html({ data: { ...data, news: [], vods: [] } });
  // The VODs card says Nothing yet; the News card is not there at all (no feed has given it items).
  assert.equal((empty.match(/Nothing yet/g) ?? []).length, 1);
  assert.doesNotMatch(empty, /data-widget="news"/);
  const dead = html({ data: { ...data, status: null, lastStream: null } });
  assert.match(dead, /Couldn(&#x27;|')t load right now/); // renderToStaticMarkup escapes the apostrophe
  const none = html({ data: null, loading: true });
  assert.match(none, /Loading/);
});

test("News: a card only once a feed has items — none for an install with no feed, nor for a feed that did not answer", () => {
  assert.match(html({}), /data-widget="news"/, "vacuity: items → the card is there");
  assert.match(html({}), /A headline/);
  for (const news of [[], null]) {
    const out = html({ data: { ...data, news } as never });
    assert.doesNotMatch(out, /data-widget="news"|>News</, JSON.stringify(news));
    assert.match(out, /data-widget="threads"/, "the rest of the grid stays");
  }
});

test("no money and no radio on Home", () => {
  const out = html({ signedIn: true });
  // "Earned points" (the install's own word) is the Leaderboard's earn-only face (never a money
  // board) — the word alone is not money; buying it would be.
  assert.doesNotMatch(out, /Donate|Subscribe|Buy points|Get points|Buy Qorm|Get Qorm|\$|Radio/);
  assert.match(out, /Earned points/);
});

test("compact (live, under the player): the same grid and the same cards as offline Home, the own card among them in its place — never one sideways row", () => {
  const live = html({ variant: "compact", signedIn: true, signedInAs: "@fern:example.org" });
  const offline = html({ signedIn: true, signedInAs: "@fern:example.org" });
  assert.doesNotMatch(live, /Example heading|<header/);
  assert.doesNotMatch(live, /overflow-x-auto/, "a sideways-scrolling row is back");
  assert.match(live, /<div class="h-full overflow-y-auto p-3 @container[^"]*">/, "the pane scrolls down and is the grid's size container");
  // The own card is a card there like any other (the owner, 2026-11-25: "in some views I wasn't
  // able to see the viewer card on the home tab").
  assert.match(live, /data-widget="me"/, "the own card is left out under the player");
  const ids = ["me", ...HOME_WIDGETS.map((w) => w.id)];
  assert.deepEqual(order(live), order(offline), "the live grid's order is the offline grid's");
  for (const id of ids) {
    const tag = (out: string) => out.match(new RegExp(`<section data-widget="${id}"[^>]*>`))?.[0];
    assert.ok(tag(live), `${id} drawn live`);
    assert.equal(tag(live), tag(offline), `${id}: a live card wears the offline card's places and classes`);
  }
});

test("compact: the own card follows the saved layout — folded stays folded, closed stays closed; signed out the sign-in card is kept", () => {
  const folded = html({ variant: "compact", signedIn: true, signedInAs: "@fern:example.org", layout: setFolded(productLayout(), "me", true) });
  assert.match(folded.match(/<section data-widget="me"[^>]*>/)?.[0] ?? "", /data-folded/, "a folded own card opens under the player");
  const closed = html({ variant: "compact", signedIn: true, signedInAs: "@fern:example.org", layout: hideWidget(productLayout(), "me") });
  assert.doesNotMatch(closed, /data-widget="me"/, "a closed own card comes back under the player");
  assert.match(closed, /data-widget="status"/);
  const out = html({ variant: "compact", signedIn: false, layout: hideWidget(productLayout(), "me") });
  assert.match(out.slice(out.indexOf('data-widget="me"')).split("</section>")[0]!, /Sign in or create an account/);
});

test("grid panels clip to their cell (the Card inside fills and clips) and have no fixed width — the grid's cells size them", () => {
  const out = html({ signedIn: true });
  for (const w of HOME_WIDGETS) {
    const m = out.match(new RegExp(`<section data-widget="${w.id}"[^>]* class="([^"]*)"[^>]*><section class="chrome-card bb-card"[^>]* data-fill=""`));
    assert.ok(m, `${w.id}: a filling Card inside`);
    const cls = m[1]!.split(/\s+/);
    assert.ok(!cls.some((c) => /^(w-\d|basis-|grow)/.test(c)), `${w.id} grid classes`);
  }
});

test("Active threads: title, reply count, room, and a button per row", () => {
  const out = html({ signedIn: true });
  assert.match(out, /Active threads/);
  assert.match(out, /Stream lead-up videos/);
  assert.match(out, /1 reply/);
  assert.match(out, /Content/);
});

test("news rows carry the feed's picture, or an empty block of the same size so titles line up", () => {
  const out = html({});
  assert.match(out, /<img[^>]+src="https:\/\/img\/1\.jpg"/);
  assert.match(out, /data-thumb="none"/);
  assert.match(out, /Feed · 1h ago/);
});

test("VOD rows carry YouTube's own thumbnail — no API, no scrape", () => {
  assert.match(html({}), /<img[^>]+src="https:\/\/i\.ytimg\.com\/vi\/v1\/mqdefault\.jpg"/);
});

// ── task 102: one grid of cells ─────────────────────────────────────────────────────────────
/** Each card's four places as written on it (style --p1 … --p4). */
const placesIn = (out: string) => new Map([...out.matchAll(/<section data-widget="([a-z]+)"[^>]* style="--p1:([^;]+);--p2:([^;]+);--p3:([^;]+);--p4:([^;"]+)"/g)]
  .map((m) => [m[1]!, [m[2], m[3], m[4], m[5]]]));

test("every card carries its place for 1, 2, 3 and 4 columns from the one placement function (the spec's picture, exact)", () => {
  // Signed out: the sign-in card is 4 rows. Threads 2×2, News 1×4, VODs 2×3; status and the
  // Leaderboard closed.
  let l = hideWidget(hideWidget(productLayout(), "status"), "boards");
  l = setSize(setSize(setSize(l, "threads", 2, 2), "news", 1, 4), "vods", 2, 3);
  l = moveTo(moveTo(l, "threads", "vods", "before"), "news", "vods", "before");
  const got = placesIn(html({ layout: l }));
  assert.deepEqual([...got.keys()], ["me", "threads", "news", "vods"]);
  assert.deepEqual(got.get("me"), ["1 / 1 / span 4 / span 1", "1 / 1 / span 4 / span 2", "1 / 1 / span 4 / span 1", "1 / 1 / span 4 / span 1"]);
  assert.deepEqual(got.get("threads"), ["5 / 1 / span 2 / span 1", "5 / 1 / span 2 / span 2", "1 / 2 / span 2 / span 2", "1 / 2 / span 2 / span 2"]);
  assert.deepEqual(got.get("news"), ["7 / 1 / span 4 / span 1", "7 / 1 / span 4 / span 2", "3 / 2 / span 4 / span 2", "1 / 4 / span 4 / span 1"]);
  assert.deepEqual(got.get("vods"), ["11 / 1 / span 3 / span 1", "11 / 1 / span 3 / span 2", "7 / 1 / span 3 / span 3", "3 / 2 / span 3 / span 2"]);
});

test("one grid: no flex-basis widths, no side column, no viewport breakpoint deciding a card", () => {
  for (const signedIn of [false, true]) {
    const out = html({ signedIn });
    assert.match(out, /<div class="h-full overflow-y-auto p-3 md:p-4 @container page-text-scope \[overflow-anchor:none\]">/, "the scroller is the size container (and the page text scope, #256)");
    assert.match(out, /<div data-home-grid="true" class="min-w-0">/);
    assert.equal((out.match(/data-home-grid=/g) ?? []).length, 1, "ONE grid, the own card in it");
    assert.ok(out.indexOf('data-widget="me"') > out.indexOf("data-home-grid"), "the own card is a cell of it");
    assert.doesNotMatch(out, /basis-\[|grow-\[2\]|basis-full|@\[36\.5rem\]|data-home-flow|data-width=|col-span|md:grid-cols|lg:grid-cols/);
    assert.doesNotMatch(out, /md:hidden|hidden md:|md:flex-row|md:w-16/, "VODs' shape follows Home's width, never the window's");
  }
});

test("signed out: the own card is the sign-in card, first, even when the layout closed it", () => {
  const out = html({ signedIn: false, layout: hideWidget(productLayout(), "me") });
  assert.equal(order(out)[0], "me");
  assert.match(out.slice(out.indexOf('data-widget="me"')).split("</section>")[0]!, /Sign in or create an account/);
  assert.equal(placesIn(out).get("me")![3], "1 / 1 / span 4 / span 1", "its own fixed height (4 rows)");
});

test("Review Focus 2: a hidden or unavailable card renders nothing and takes no cell at any column count", () => {
  const all = placesIn(html({}));
  const without = placesIn(html({ layout: hideWidget(productLayout(), "vods") }));
  assert.ok(!without.has("vods") && all.has("vods"), "vacuity: VODs is drawn when not hidden");
  // Threads starts where VODs started, at every column count: no hole where VODs was.
  const start = (area: string) => area.split(" / span")[0];
  for (let i = 0; i < 4; i++) assert.equal(start(without.get("threads")![i]!), start(all.get("vods")![i]!), `cols ${i + 1}`);
  const noBoards = html({ data: { ...data, leaderboard: { on: false } } as never });
  assert.doesNotMatch(noBoards, /data-widget="boards"/, "a Leaderboard switched off: no card");
  assert.doesNotMatch(html({}), /data-widget="highlights"/, "nothing pinned: no Highlights card");
});

test("the status card: two columns beside the own card where three or four fit; on two the own card is the whole line above it", () => {
  const p = placesIn(html({}));
  assert.equal(p.get("status")![3], "1 / 2 / span 2 / span 2", "4 columns: beside the sign-in card");
  assert.equal(p.get("status")![2], "1 / 2 / span 2 / span 2", "3 columns: beside it");
  assert.equal(p.get("me")![1], "1 / 1 / span 4 / span 2", "2 columns: the own card takes the whole line…");
  assert.equal(p.get("status")![1], "5 / 1 / span 2 / span 2", "…and status is under it");
  assert.equal(p.get("me")![3], "1 / 1 / span 4 / span 1", "4 columns: the own card stays one column (cards beside it)");
});

const layoutShape = (out: string) => [...out.matchAll(/<div class="(h-full overflow-y-auto[^"]*)">|<div class="([^"]*)" data-home-lists="true">|<div data-home-grid="true" class="([^"]*)">/g)].map((m) => m[1] ?? m[2] ?? m[3]);

test("restart: the first frame after a reload (no body yet) and a remembered body wear the same grid", () => {
  const first = layoutShape(html({ data: null, loading: true, signedIn: true }));
  assert.ok(first.length >= 3, `vacuity: the scroller, the lists and the grid: ${first}`);
  assert.deepEqual(layoutShape(html({ signedIn: true })), first);
});

test("retry: a failed refresh that keeps the last body keeps the same grid", () => {
  const retry = html({ error: true });
  assert.match(retry, /a refresh failed/, "vacuity: the retry state rendered");
  assert.deepEqual(layoutShape(retry), layoutShape(html({})));
});

test("the widget order: what's going on → VODs → threads → leaderboard → news", () => {
  assert.deepEqual(HOME_WIDGETS.map((w) => w.id), ["status", "vods", "threads", "boards", "news"]);
});

test("VODs at their own shape: 'Last stream' and one big still on one column, three rows on more — by Home's width", () => {
  const out = html({ data: { ...data, vods: [
    { id: "v1", title: "Last night's replay", duration: "8:55:00", when: "1d ago" },
    { id: "v2", title: "Two nights ago", duration: "7:00:00", when: "2d ago" },
    { id: "v3", title: "Three nights ago", duration: "6:00:00", when: "3d ago" },
  ] } });
  assert.match(out, /<span class="@min-\[34\.75rem\]:hidden">Last stream<\/span><span class="hidden @min-\[34\.75rem\]:inline">Latest VODs<\/span>/);
  assert.match(out, /<img[^>]+src="https:\/\/i\.ytimg\.com\/vi\/v1\/mqdefault\.jpg"[^>]+class="[^"]*w-full flex-1 min-h-0 @min-\[34\.75rem\]:w-16 @min-\[34\.75rem\]:h-9/);
  assert.equal((out.match(/<li class="min-w-0 min-h-14 hidden @min-\[34\.75rem\]:block ">/g) ?? []).length, 2, "rows 2–3 only on two columns or more");
  assert.match(placesIn(out).get("vods")![0]!, / \/ 1 \/ span 6 \/ span 1$/, "one column: the big still's 6 rows");
  assert.match(placesIn(out).get("vods")![1]!, /span 5 \//, "two columns: the rows for three lines");
});

test("one VOD or none: no hidden rows, and 'Nothing yet' when the list is empty", () => {
  assert.doesNotMatch(html({}), /hidden @min-\[34\.75rem\]:block/);
  assert.match(html({ data: { ...data, vods: [] } }), /Nothing yet/);
});

// ── task 63: the viewer's layout ────────────────────────────────────────────────────────────
const withHighlights = { ...data, highlights: [{ id: 1, platform: "twitch", name: "ana", text: "a pinned line", emotes: null, ts: Date.parse("2026-09-24T12:00:00.000Z") }] };

test("no stored layout draws exactly today's page: the product's layout IS the page without one", () => {
  assert.equal(html({ layout: productLayout() }), html({}));
  assert.equal(html({ signedIn: true, variant: "compact", layout: productLayout() }), html({ signedIn: true, variant: "compact" }));
});

test("a person's layout: their order, their widths in columns, the whole line", () => {
  let l = moveTo(productLayout(), "news", "status", "before");
  l = setSize(setSize(l, "news", "f", null), "status", 1, null);
  l = setSize(l, "threads", 2, null);
  const out = html({ layout: l });
  assert.deepEqual(order(out), ["me", "news", "status", "vods", "threads", "boards"]);
  const p = placesIn(out);
  assert.match(p.get("news")![3]!, /^5 \/ 1 \/ span \d+ \/ span 4$/, "news: the whole line under the sign-in card");
  assert.match(p.get("me")![3]!, /span 4$/, "the sign-in card grew to the line's end: nothing fits beside it before the whole-line News");
  assert.match(p.get("threads")![3]!, /span 2$/);
  assert.match(p.get("threads")![2]!, /span [23]$/, "a 2-wide card on 3 columns (grown when its line has room)");
});

test("a line with two-line text is held at its full height (min-h on the line), so every line is the height cardRows.ts counts — a short pin or headline leaves no gap under the list, and its who · when stays under it", () => {
  const out = html({ data: { ...withHighlights, vods: [{ id: "v1", title: "Replay", duration: "1:00:00", when: "1d ago" }] } });
  const card = (o: string, id: string) => o.slice(o.indexOf(`data-widget="${id}"`)).split("</section>")[0]!;
  // 56 px = two text-sm lines (40) + a text-xs line (16): min-h-14; News with pictures and no
  // details: the 48 px picture, min-h-12; no details, no pictures: the two lines, min-h-10.
  assert.match(card(out, "highlights"), /<li class="min-w-0 min-h-14">/);
  assert.match(card(out, "news"), /<li class="min-w-0 min-h-14">/);
  assert.match(card(html({ layout: setSize(productLayout(), "vods", 1, 5), data: { ...data, vods: [1, 2].map((i) => ({ id: `v${i}`, title: "R", duration: "1:00:00", when: "1d ago" })) } }), "vods"), /<li class="min-w-0 min-h-14 /);
  assert.match(card(html({ layout: setOption(productLayout(), "news", "d", false) }), "news"), /<li class="min-w-0 min-h-12">/);
  assert.match(card(html({ layout: setOption(setOption(productLayout(), "news", "d", false), "news", "p", false) }), "news"), /<li class="min-w-0 min-h-10">/);
  assert.doesNotMatch(out, /line-clamp-2 min-h-10/, "the text itself is not held (its who · when would float below it)");
});

test("each card's settings change what it shows: lines from its rows, pictures, details, title", () => {
  const news = Array.from({ length: 8 }, (_, i) => ({ ...data.news[0]!, id: `n${i}`, guid: `g${i}`, title: `Headline ${i}` }));
  const body = { ...data, news };
  const count = (out: string) => (out.match(/Headline \d/g) ?? []).length;
  assert.equal(count(html({ data: body })), 4, "default: four");
  assert.equal(count(html({ data: body, layout: setSize(productLayout(), "news", 1, 10) })), 8, "10 rows hold 8 lines");
  assert.equal(count(html({ data: body, layout: setSize(productLayout(), "news", 1, 4) })), 2, "4 rows hold 2");
  const bare = html({ data: body, layout: setOption(setOption(setOption(productLayout(), "news", "p", false), "news", "d", false), "news", "t", false) });
  const newsCard = bare.slice(bare.indexOf('data-widget="news"'));
  assert.doesNotMatch(newsCard, /<img|data-thumb/, "pictures off");
  assert.doesNotMatch(newsCard, /Feed · /, "source and time off");
  assert.doesNotMatch(newsCard, /<h2[^>]*>News<\/h2>/, "title off");
  assert.match(newsCard, /Headline 0/, "vacuity: the rows are still there");
  assert.match(newsCard, /<ul class="home-lines /, "whole lines only (the guard)");
});

test("VODs with 3 rows chosen is the big still under 'Last stream' everywhere; 5 rows is three small rows everywhere", () => {
  const vods = [1, 2, 3, 4].map((i) => ({ id: `v${i}`, title: `Replay ${i}`, duration: "1:00:00", when: `${i}d ago` }));
  const one = html({ data: { ...data, vods }, layout: setSize(productLayout(), "vods", 1, 3) });
  assert.match(one, /<h2 class="text-sm font-semibold text-strong truncate">Last stream<\/h2>/);
  assert.match(one, /class="[^"]*w-full flex-1 min-h-0"/);
  assert.doesNotMatch(one, /@min-\[34\.75rem\]:(hidden|block)/, "no one/more-columns split once a size is chosen");
  const three = html({ data: { ...data, vods }, layout: setSize(productLayout(), "vods", 1, 5) });
  assert.equal((three.match(/Replay \d/g) ?? []).length, 3);
  assert.doesNotMatch(three, /w-full flex-1 min-h-0/);
});


test("a hidden card is not drawn; Highlights shows once something is pinned; Here now only for a signed-in viewer who added it", () => {
  assert.doesNotMatch(html({ layout: hideWidget(productLayout(), "vods") }), /data-widget="vods"/);
  assert.doesNotMatch(html({}), /data-widget="highlights"/, "nothing pinned: no Highlights card");
  const hl = html({ data: withHighlights as never });
  assert.deepEqual(order(hl), ["me", "status", "vods", "threads", "highlights", "boards", "news"]);
  assert.match(hl, /a pinned line/);
  assert.match(hl, /ana<\/span> · pinned 1d ago/);
  const here = addWidget(productLayout(), "here", () => true);
  assert.doesNotMatch(html({ layout: here, signedIn: false }), /data-widget="here"/, "signed out: no member counts");
  assert.match(html({ layout: here, signedIn: true }), /data-widget="here"/);
});

test("the status card: the next scheduled stream while offline, and each line its own setting", () => {
  const next = { ...data, status: { live: false, viewers: null, community: { name: "cleo", avatarUrl: null }, nextStart: Date.parse("2026-09-25T15:20:00.000Z") } };
  const out = html({ data: next as never });
  assert.match(out, /Next stream<\/span> <span class="text-muted">in 3h 20m<\/span>/);
  assert.match(out, /cleo<\/span> is live/);
  const quiet = html({ data: next as never, layout: setOption(setOption(productLayout(), "status", "n", false), "status", "c", false) });
  assert.doesNotMatch(quiet, /Next stream|is live/);
  assert.match(quiet, /Last stream ended/, "vacuity: the card still says when the last one ended");
});

const noopEditor = (editing: boolean) => ({
  editing, setEditing: noop, update: noop, reset: noop, saveForEveryone: async () => true, clearSite: async () => true,
  hasOwn: false, siteSet: false, isAdmin: false, signedIn: false,
});

test("Edit layout: one quiet button after the cards, only where a layout owner is given", () => {
  assert.doesNotMatch(html({}), /Edit layout/, "no editor (a read-only render): no button");
  const out = html({ editor: noopEditor(false) });
  assert.match(out, />Edit layout<\/button>/);
  assert.ok(out.indexOf(">Edit layout<") > out.lastIndexOf("data-widget="), "after every card, never above them");
  assert.doesNotMatch(out, /data-card-controls|inert/, "nothing is draggable outside Edit layout");
});

test("in Edit layout every card's body is inert and wears a grip, a ⋯ menu and a resize corner — a hidden title still names the card", () => {
  const out = html({ editor: noopEditor(true), layout: setOption(productLayout(), "news", "t", false) });
  for (const w of HOME_WIDGETS) {
    const card = out.slice(out.indexOf(`data-widget="${w.id}"`)).split("</section>")[0]!;
    assert.match(card, /data-card-controls/, `${w.id}: controls`);
    // Named, never explained (after the review): the keys are the platform's own, said nowhere.
    assert.match(card, /aria-label="Move [^".]+"/, `${w.id}: grip`);
    assert.match(card, /aria-label="[^"]+ settings" aria-haspopup="menu"/, `${w.id}: menu`);
    assert.match(card, /aria-label="Resize [^".]+"/, `${w.id}: corner`);
    assert.match(card, /<div data-card-body="true" class="text-sm text-secondary flex-1 min-h-0 flex flex-col" inert="">/, `${w.id}: inert body`);
  }
  assert.match(out.slice(out.indexOf('data-widget="news"')), /<span class="text-xs text-muted truncate flex-1">News<\/span>/);
  assert.match(out, /aria-label="Edit layout"/);
  assert.match(out, /Every card is on Home/, "Here now is in the tray but needs an account: nothing to add signed out");
  assert.match(out, />Done</);
  assert.doesNotMatch(out, /Use for everyone/, "not an admin: no site-wide save");
  assert.match(html({ editor: { ...noopEditor(true), isAdmin: true, signedIn: true } }), /Use for everyone/);
  assert.match(html({ editor: { ...noopEditor(true), signedIn: true }, signedIn: true }), /Add a card \(1\)/, "signed in: Here now waits in the tray");
});

// ── task 102, plan Task 8: layouts saved before the grid ────────────────────────────────────
// Five real-shaped "1:" layouts, drawn on the page: the order, and each card's cell at 4, 2 and 1
// columns (signed out: the sign-in card is 4 rows; What's going on says Offline and the last
// stream: 2 rows). Today's look for each: the own card in the column beside the cards (Narrow =
// one column, Wide = two, Full row = the whole line).
const { parseLayout, resolveLayout } = await import("./widgetLayout.ts");
const V1: [string, string | null, string][] = [
  ["the product default (1:)", null, "1:me,status,vods,threads,highlights,boards,news,-here"],
  ["the own card a full row", null, "1:me.wf,status,vods,threads,highlights,boards,news,-here"],
  ["everything Wide", null, "1:me,status,vods.w2,threads.w2,highlights.w2,boards.w2,news.w2,-here"],
  ["a hidden card", null, "1:me,status,-vods,threads,highlights,boards,news,-here"],
  ["the site's 1: over the product", "1:news,status.w1", ""],
];
// Each cell is `id:row,col x rows x cols` (gridPlace place(), drawn by the page).
const T8: Record<string, [string, string, string, string]> = {
  "the product default (1:)": [
    "me status vods threads boards news",
    "me:1,1x4x1 status:1,2x2x2 vods:1,4x5x1 threads:3,2x4x1 boards:3,3x6x1 news:5,1x6x1",
    "me:1,1x4x2 status:5,1x2x2 vods:7,1x5x1 threads:7,2x4x1 boards:11,2x6x1 news:12,1x6x1",
    "me:1,1x4x1 status:5,1x2x1 vods:7,1x6x1 threads:13,1x4x1 boards:17,1x6x1 news:23,1x6x1",
  ],
  "the own card a full row": [
    "me status vods threads boards news",
    "me:1,1x4x4 status:5,1x2x2 vods:5,3x5x1 threads:5,4x4x1 boards:7,1x6x1 news:7,2x6x1",
    "me:1,1x4x2 status:5,1x2x2 vods:7,1x5x1 threads:7,2x4x1 boards:11,2x6x1 news:12,1x6x1",
    "me:1,1x4x1 status:5,1x2x1 vods:7,1x6x1 threads:13,1x4x1 boards:17,1x6x1 news:23,1x6x1",
  ],
  "everything Wide": [
    "me status vods threads boards news",
    "me:1,1x4x1 status:1,2x2x3 vods:3,2x5x3 threads:8,1x4x2 boards:8,3x6x2 news:12,1x6x2",
    "me:1,1x4x2 status:5,1x2x2 vods:7,1x5x2 threads:12,1x4x2 boards:16,1x6x2 news:22,1x6x2",
    "me:1,1x4x1 status:5,1x2x1 vods:7,1x6x1 threads:13,1x4x1 boards:17,1x6x1 news:23,1x6x1",
  ],
  "a hidden card": [
    "me status threads boards news",
    "me:1,1x4x1 status:1,2x2x2 threads:1,4x4x1 boards:3,2x6x1 news:3,3x6x1",
    "me:1,1x4x2 status:5,1x2x2 threads:7,1x4x1 boards:7,2x6x1 news:11,1x6x1",
    "me:1,1x4x1 status:5,1x2x1 threads:7,1x4x1 boards:11,1x6x1 news:17,1x6x1",
  ],
  "the site's 1: over the product": [
    "me news status vods threads boards",
    "me:1,1x4x1 news:1,2x6x1 status:1,3x2x1 vods:1,4x5x1 threads:3,3x4x1 boards:5,1x6x1",
    "me:1,1x4x1 news:1,2x6x1 status:5,1x2x1 vods:7,1x5x1 threads:7,2x4x1 boards:11,2x6x1",
    "me:1,1x4x1 news:5,1x6x1 status:11,1x2x1 vods:13,1x6x1 threads:19,1x4x1 boards:23,1x6x1",
  ],
};
const cellsOf = (out: string, i: number) => [...placesIn(out)].map(([id, a]) => `${id}:${(a as string[])[i]!.replace(/ \/ span /g, "x").replace(/ \/ /g, ",")}`).join(" ");
test("Task 8: five layouts saved before the grid draw their order and, at 4, 2 and 1 columns, the cells written here", () => {
  for (const [name, site, mine] of V1) {
    const layout = resolveLayout(site, mine || null);
    const out = html({ layout });
    const got: [string, string, string, string] = [order(out).join(" "), cellsOf(out, 3), cellsOf(out, 1), cellsOf(out, 0)];
    assert.deepEqual(got, T8[name], name);
  }
  assert.ok(parseLayout(V1[0]![2]) !== null, "vacuity: a 1: string reads");
});

// Third review, F6: the sign-in card's marks row is counted from the same filter it is drawn from,
// and from the platforms the server knows at first paint (the page's own read, signInPlatforms):
// the card never grows after the body arrives and pushes the cards under it.
test("F6: the sign-in card's rows and its marks come from the platforms the server knew at first paint, through the one filter the marks are drawn with", () => {
  const meCell = (out: string) => out.match(/<[^>]*data-widget="me"[^>]*>/)?.[0] ?? "";
  const cold = html({ signedIn: false, data: null as never, signInPlatforms: ["twitch"] });
  const warm = html({ signedIn: false, data: { ...data, platforms: ["twitch"] } as never, signInPlatforms: ["twitch"] });
  assert.match(cold, /data-home-marks/, "the marks drawn before the body arrives");
  assert.ok(meCell(cold) !== "" && meCell(cold) === meCell(warm), `the same cell cold and warm: ${meCell(cold)} vs ${meCell(warm)}`);
  const none = html({ signedIn: false, data: { ...data, platforms: [] } as never, signInPlatforms: [] });
  const unknown = html({ signedIn: false, data: { ...data, platforms: ["nowhere"] } as never, signInPlatforms: ["nowhere"] });
  assert.doesNotMatch(unknown, /data-home-marks/, "no known mark: nothing drawn");
  assert.ok(meCell(unknown) === meCell(none), `a platform with no mark counts no marks row: ${meCell(unknown)} vs ${meCell(none)}`);
  assert.ok(meCell(cold) !== meCell(none), "vacuity: the marks row does change the cell");
});

test("fourth review 4: a failed platforms read on the server is 'not given' — the body's list still gives the sign-in marks, counted and drawn through one filter", () => {
  const out = html({ signedIn: false, data: { ...data, platforms: ["twitch"] } as never, signInPlatforms: undefined });
  assert.match(out, /data-home-marks/, "the body's marks drawn");
  const page = readFileSync(join(process.cwd(), "app/(main)/page.tsx"), "utf8");
  assert.match(page, /const platformsP = homeSignInPlatforms\(\)\.catch\(\(\) => undefined\);/);
});
