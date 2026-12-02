// Home's layout as the page reads and writes it (useHomeLayout.ts): the first frame is what the
// server drew (the cookie's copy), a move is written to the setting AND the cookie the server
// draws the next load from, a reload reads it back, and two moves in one go both land.
// Run: node --test app/features/home/useHomeLayout.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { dom, mountHook, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { moveTo, setSize, serializeLayout, productLayout, hideWidget } from "./widgetLayout.ts";

const { useHomeLayout } = await import("./useHomeLayout.ts");
const { HomeLayoutSeed } = await import("./HomeLayoutSeed.tsx");
const { HomeTab } = await import("./HomeTab.tsx");
const { readHomeLayoutCookie, HOME_LAYOUT_COOKIE } = await import("../../lib/homeLayoutCookie.ts");

const cookie = () => {
  const raw = dom.window.document.cookie.split("; ").find((c) => c.startsWith(`${HOME_LAYOUT_COOKIE}=`));
  return readHomeLayoutCookie(raw?.slice(HOME_LAYOUT_COOKIE.length + 1));
};
const clearCookie = () => { dom.window.document.cookie = `${HOME_LAYOUT_COOKIE}=; path=/; max-age=0`; };
const seeded = (site: string | null, mine: string | null) => {
  const Seeded = ({ children }: { children: ReactNode }) => createElement(HomeLayoutSeed, { site, mine, isAdmin: false }, children);
  return Seeded;
};

// The cards after the own card (which sits beside them, first in the layout since task 98).
const ids = (l: readonly { id: string; hidden: boolean }[]) => l.filter((p) => !p.hidden && p.id !== "me").map((p) => p.id);
const newsFirst = serializeLayout(moveTo(productLayout(), "news", "status", "before"));

test("the server's frame: HomeTab drawn with the cookie's layout puts the cards in that order (no default first)", () => {
  const out = renderToStaticMarkup(createElement(HomeLayoutSeed, { site: null, mine: newsFirst, isAdmin: false },
    createElement(HomeTab, {
      active: false, signedIn: false, variant: "grid", selectedVodId: null, onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {},
      initial: { status: null, lastStream: null, news: [{ id: "n", feedId: 1, feedTitle: "F", guid: "g", title: "T", link: null, summary: null, imageUrl: null, publishedAt: null }], vods: null, threads: null, boards: null, platforms: [], generatedAt: "2026-09-25T12:00:00.000Z" },
    })));
  const order = [...out.matchAll(/data-widget="([a-z]+)"/g)].map((m) => m[1]);
  assert.equal(order[0], "me", "the own card, beside the cards");
  assert.equal(order[1], "news");
  assert.ok(order.indexOf("status") > 0, `status after news: ${order}`);
});

test("a person who never arranged Home follows the site's layout; nothing is written for them", async () => {
  resetStorage(); clearCookie();
  const site = serializeLayout(hideWidget(productLayout(), "boards"));
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(site, null) });
  assert.ok(!ids(h.current.layout).includes("boards"));
  assert.equal(h.current.hasOwn, false);
  assert.equal(h.current.siteSet, true);
  assert.equal(localStorage.getItem("home_grid"), null);
  await h.unmount();
});

test("a move writes the setting and the cookie the server draws from; restart: a fresh mount reads it back", async () => {
  resetStorage(); clearCookie();
  const a = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, null) });
  await a.act(() => a.current.update((l) => moveTo(l, "news", "status", "before")));
  assert.equal(ids(a.current.layout)[0], "news");
  assert.equal(localStorage.getItem("home_grid"), newsFirst);
  assert.equal(cookie(), newsFirst, "the next load is drawn this way by the server");
  await a.unmount();
  const b = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, cookie()) });
  assert.equal(ids(b.current.layout)[0], "news");
  assert.equal(b.current.hasOwn, true);
  await b.unmount();
});

test("retry: two edits in one go each build on the stored layout, not on a stale render's copy", async () => {
  resetStorage(); clearCookie();
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, null) });
  await h.act(() => {
    h.current.update((l) => moveTo(l, "news", "status", "before"));
    h.current.update((l) => setSize(l, "threads", 1, 10));
  });
  const stored = localStorage.getItem("home_grid")!;
  assert.match(stored, /^2:me,news,status/);
  assert.match(stored, /threads\.h10/, "the second edit kept the first");
  await h.unmount();
});

test("Reset: back to the site's layout, the setting emptied (so the account's copy empties too) and the cookie gone", async () => {
  resetStorage();
  localStorage.setItem("home_grid", newsFirst);
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, newsFirst) });
  assert.equal(ids(h.current.layout)[0], "news");
  await h.act(() => h.current.reset());
  assert.equal(ids(h.current.layout)[0], "status");
  assert.equal(localStorage.getItem("home_grid"), "");
  assert.equal(cookie(), "2:", "the cookie says 'nothing of mine' (an empty layout), so the server never falls back to the old one");
  assert.equal(h.current.hasOwn, false);
  await h.unmount();
});

test("the setting Home writes is the registry's homeGrid (so it syncs, and Reset and looks leave it)", async () => {
  const { ENTRIES, SITE_SCOPED_LS, LOOK_KEYS } = await import("../../lib/settingsRegistry.ts");
  const { HOME_LAYOUT_LS } = await import("../../lib/homeLayoutCookie.ts");
  assert.equal(ENTRIES.homeGrid.ls, HOME_LAYOUT_LS);
  assert.ok(SITE_SCOPED_LS.has(HOME_LAYOUT_LS), "behavior: the /chat window never seeds its own copy");
  assert.ok(!LOOK_KEYS.includes("homeGrid") && !LOOK_KEYS.includes("homeLayout"), "not part of a look");
});

test("an unreadable stored layout (an old format, junk) is the site's layout, never a blank Home", async () => {
  resetStorage();
  localStorage.setItem("home_grid", "{\"v\":9}");
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, null) });
  assert.deepEqual(ids(h.current.layout), ids(productLayout()));
  await h.unmount();
});

// ── task 102, plan Task 8 ───────────────────────────────────────────────────────────────────
const every = (l: readonly { id: string; hidden: boolean }[]) => l.filter((p) => !p.hidden).map((p) => p.id);
test("Task 8: the site's 1: under a person's 2: merge (the person's order, the site's widths where the person said nothing); the first edit writes 2:", async () => {
  resetStorage(); clearCookie();
  const site = "1:news.w2,status,me.wf";
  const mine = serializeLayout(moveTo(productLayout(), "threads", "status", "before"));
  localStorage.setItem("home_grid", mine);
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(site, mine) });
  assert.ok(mine.startsWith("2:"), "vacuity: the person's copy is 2:");
  assert.equal(every(h.current.layout)[0], "me");
  assert.ok(every(h.current.layout).indexOf("threads") < every(h.current.layout).indexOf("status"), "the person's order");
  await h.act(() => h.current.update((l) => moveTo(l, "news", "me", "before")));
  assert.match(localStorage.getItem("home_grid")!, /^2:news/, "an edit writes 2:");
  await h.unmount();
});

test("Task 8: a person's 1: is read, drawn, and never rewritten until they edit; then it is 2: (restart: a fresh mount reads the 2: back; retry: the same edit twice is one change)", async () => {
  resetStorage(); clearCookie();
  const old = "1:news.w2.rs,me,status,vods,threads";
  localStorage.setItem("home_grid", old);
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, old) });
  assert.equal(every(h.current.layout)[0], "me", "the own card beside the cards reads first");
  assert.equal(localStorage.getItem("home_grid"), old, "reading never rewrites it");
  await h.act(() => h.current.update((l) => moveTo(l, "status", "me", "before")));
  const written = localStorage.getItem("home_grid")!;
  assert.match(written, /^2:status,me,news\.w2\.h\d+/, "the edit writes 2:, the converted rows kept");
  await h.act(() => h.current.update((l) => moveTo(l, "status", "me", "before")));
  assert.equal(localStorage.getItem("home_grid"), written, "the same edit again: nothing more");
  await h.unmount();
  const again = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, cookie()) });
  assert.equal(serializeLayout(again.current.layout).slice(0, written.length), written.slice(0, written.length), "restart: read back as written");
  await again.unmount();
});

test("Task 8: an admin's Use for everyone writes the site's layout as 2:, and the admin's own page follows it", async () => {
  resetStorage(); clearCookie();
  const puts: { url: string; body: unknown }[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
    puts.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const old = "1:news.w2,me,status";
  localStorage.setItem("home_grid", old);
  const Admin = ({ children }: { children: ReactNode }) => createElement(HomeLayoutSeed, { site: "1:status", mine: old, isAdmin: true }, children);
  const h = await mountHook(() => useHomeLayout(true), { wrapper: Admin });
  let ok = false;
  await h.act(async () => { ok = await h.current.saveForEveryone(); });
  assert.equal(ok, true);
  const put = puts.find((p) => p.url.includes("home.layout"))!;
  assert.ok(put, "vacuity: the site's key was written");
  assert.match((put.body as { value: string }).value, /^2:me,news\.w2,-here,status,/, `2:, in the order the admin sees: ${(put.body as { value: string }).value}`);
  assert.equal(localStorage.getItem("home_grid"), "", "the admin's own copy now follows the site's");
  await h.unmount();
});

// ── after the review (task 102): the new form under a NEW setting key ───────────────────────
// An old page (cached, or another device not yet updated) reads "2:" as nothing and, on its next
// fold, writes "1:" from the default: under the old key that wiped the person's arrangement. The
// grid's form lives under its own key (home_grid, its own local-storage name and cookie); the old
// key (home_layout) is only read, as a fallback, and never written by this code.
const NEW_LS = "home_grid", OLD_LS = "home_layout";
/** The task 98 writer itself (fixtures/widgetLayout.c17284ec.ts.txt, byte for byte). */
async function oldWriter() {
  const dir = mkdtempSync(join(tmpdir(), "home-old-writer-"));
  const to = join(dir, "widgetLayout.c17284ec.ts");
  copyFileSync(fileURLToPath(new URL("./fixtures/widgetLayout.c17284ec.ts.txt", import.meta.url)), to);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an old module loaded at run time: its types are its own
    return (await import(pathToFileURL(to).href)) as any;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const oldCookie = () => {
  const raw = dom.window.document.cookie.split("; ").find((c) => c.startsWith(`${OLD_LS}=`));
  return raw ? decodeURIComponent(raw.slice(OLD_LS.length + 1)) : null;
};

test("after the review: a write by the old code (its own 1: writer, under the old key and cookie) leaves the new key untouched, and the page keeps drawing the person's own arrangement", async () => {
  resetStorage(); clearCookie();
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, null) });
  await h.act(() => h.current.update((l) => moveTo(setSize(l, "news", 3, 9), "news", "me", "before")));
  const mine = localStorage.getItem(NEW_LS)!;
  assert.match(mine, /^2:news\.w3\.h9,me/, "the edit is written under the new key");
  assert.equal(localStorage.getItem(OLD_LS), null, "never under the old one");
  // The old page folds a card: its writer serializes ITS default with one fold, under ITS key.
  const old = await oldWriter();
  const written: string = old.serializeLayout(old.setFolded(old.productLayout(), "boards", true));
  assert.match(written, /^1:/, "vacuity: the old writer writes 1:");
  localStorage.setItem(OLD_LS, written);
  dom.window.document.cookie = `${OLD_LS}=${encodeURIComponent(written)}; path=/`;
  dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key: OLD_LS }));
  await h.act(async () => {});
  assert.equal(localStorage.getItem(NEW_LS), mine, "the new key is untouched");
  assert.equal(every(h.current.layout)[0], "news", "and the person's arrangement is still the one drawn");
  await h.unmount();
});

test("after the review: nothing under the new key → the old key's 1: is read and converted for display; the first edit writes ONLY the new key (and its cookie); the old key keeps what the old code wrote", async () => {
  resetStorage(); clearCookie();
  const old = "1:news.w2,me,status";
  localStorage.setItem(OLD_LS, old);
  dom.window.document.cookie = `${OLD_LS}=${encodeURIComponent(old)}; path=/`;
  const h = await mountHook(() => useHomeLayout(false), { wrapper: seeded(null, old) });
  assert.equal(every(h.current.layout)[0], "me", "the old 1: is drawn (converted)");
  assert.equal(h.current.hasOwn, true);
  assert.equal(localStorage.getItem(NEW_LS), null, "reading writes nothing");
  await h.act(() => h.current.update((l) => moveTo(l, "status", "me", "before")));
  assert.match(localStorage.getItem(NEW_LS)!, /^2:status,me,news\.w2/);
  assert.match(cookie() ?? "", /^2:status,me/, "the new cookie carries it to the server");
  assert.equal(localStorage.getItem(OLD_LS), old, "the old key is never written");
  assert.equal(oldCookie(), old, "nor the old cookie");
  // Reset: back to the site's — the new key emptied; the old 1: is NOT read again.
  await h.act(() => h.current.reset());
  assert.equal(localStorage.getItem(NEW_LS), "");
  assert.equal(h.current.hasOwn, false, "reset means the site's, not the old layout back");
  assert.equal(cookie(), "2:", "the new cookie says 'nothing of mine' (so the server does not fall back to the old cookie)");
  await h.unmount();
});

test("after the review: the registry carries both keys — the new one is Home's, the old one only so an old page and the account sync keep theirs; both are behavior (the /chat window never seeds a copy)", async () => {
  const { ENTRIES, SITE_SCOPED_LS } = await import("../../lib/settingsRegistry.ts");
  assert.equal(ENTRIES.homeGrid.ls, NEW_LS);
  assert.equal(ENTRIES.homeLayout.ls, OLD_LS);
  assert.ok(SITE_SCOPED_LS.has(NEW_LS) && SITE_SCOPED_LS.has(OLD_LS));
});
