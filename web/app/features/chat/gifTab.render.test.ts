// The live chat composer's picker and its Gif tab, rendered through the real ChatInput. The picker's
// tabs are Emote | Emoji | Gif; the Gif tab is there only with a GIPHY key set, the room's GIF
// setting not off, and a sender that setting allows (under `subscribers`: a Supporter or staff), and
// there is no separate GIF button. The tab shows GIPHY's trending GIFs until something is typed, then
// that search, asked straight from the browser with the key and the room's rating; each GIF at its own
// shape, two to a row; one call per search and nothing asked on scroll (the site's allowance with
// the service is small); GIPHY's mark under
// the results; a refusal says so. A pick goes out at once as its own line: the GIF's bracketed title,
// with the one GIF under it. GIPHY here is a stand-in answer.
//
// chatGifs reads the room once per page, so each case mounts its own copy of ChatInput and of
// chatGifs (`?page=N`), as a freshly loaded page would.
//
// Run: systemd-run --user --scope -p MemoryMax=3G env -u DATABASE_URL node --test app/features/chat/gifTab.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub, installIntersectionObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
const io = installIntersectionObserverStub();
if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => {};

// ── The network, by address ────────────────────────────────────────────────────
type Room = { gifMode: string; gifRating: string; giphyKey: string | null; gifProvider?: string; klipyKey?: string | null };
let room: Room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
let me: { supporter: boolean; isAdmin?: boolean; isMod?: boolean } = { supporter: false };
let giphy: (url: URL) => Response | Promise<Response> = () => Response.json({ data: [] });
let asked: string[] = [];
let roomReads = 0;
(globalThis as unknown as { fetch: unknown }).fetch = async (input: string | URL) => {
  const url = new URL(String(input), "https://site.test");
  if (url.hostname !== "site.test") { asked.push(url.toString()); return giphy(url); }
  if (url.pathname === "/api/mod/slowmode") { roomReads++; return Response.json({ slowModeSeconds: 0, exempt: false, ...room }); }
  if (url.pathname === "/api/me") return Response.json({ matrixId: "@robin:site.test", ...me });
  return Response.json({});
};

// ── A fresh page: ChatInput and chatGifs copies of their own ───────────────────
let page = 0;
const transpile = (url: string) => ts.transpileModule(readFileSync(fileURLToPath(url.slice(0, url.indexOf("?"))), "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
}).outputText;
type R = { url: string; shortCircuit?: boolean };
(nodeModule as unknown as { registerHooks: (h: {
  resolve(s: string, c: { parentURL?: string }, next: (s: string, c: unknown) => R): R;
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
}) => void }).registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    const q = /\/features\/chat\/ChatInput\.tsx(\?page=\d+)$/.exec(context.parentURL ?? "")?.[1];
    return q && specifier === "@/app/lib/chatGifs" ? { ...r, url: r.url + q } : r;
  },
  load(url, context, next) {
    if (!/\/(ChatInput|chatGifs)\.tsx\?page=\d+$/.test(url)) return next(url, context);
    return { format: "module", source: transpile(url), shortCircuit: true };
  },
});
const { BadgesProvider } = await import("../../lib/BadgesContext.tsx");
const { createRoot } = await import("react-dom/client");
test.after(() => resetStorage());

const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
type Sent = { text: string; gifs: unknown };

async function mount(): Promise<{ host: HTMLElement; sent: Sent[]; done: () => Promise<void> }> {
  const { default: ChatInput } = await import(`./ChatInput.tsx?page=${++page}`) as typeof import("./ChatInput.tsx");
  const sent: Sent[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const noop = () => {};
  await act(async () => {
    root.render(React.createElement(BadgesProvider, null, React.createElement(ChatInput, {
      replyTo: null, onClearReply: noop, onRestoreReply: noop, mentionCandidates: [], isMod: false,
      onSendMessage: async (text: string, _r: unknown, _d: unknown, _s: unknown, _e: unknown, _id: unknown, gifs: unknown) => {
        sent.push({ text, gifs }); return null;
      },
      anchorToBottom: noop, matrixId: "@robin:site.test", canonicalId: null,
      onShowTimestampsChange: noop, onShowMatrixNameChange: noop, isPopout: false,
    })));
  });
  let up = true;
  const done = async () => { if (!up) return; up = false; await act(async () => { root.unmount(); }); host.remove(); };
  mounted.push(done);
  await tick(20);
  return { host, sent, done };
}
// A case that fails before its own unmount still unmounts, so the file ends.
const mounted: (() => Promise<void>)[] = [];
test.afterEach(async () => { for (const d of mounted.splice(0)) await d(); });

const doc = () => dom.window.document;
/** Opens the composer's picker with its one button. */
const openPicker = async (host: HTMLElement) => {
  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Emotes"]')!.click(); });
  await tick(10);
};
const tabNames = () => [...doc().querySelectorAll('[role="tab"]')].map((t) => t.textContent);
const openGifTab = async () => {
  const t = [...doc().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Gif");
  assert.ok(t, "no Gif tab");
  await act(async () => { t.click(); });
  await tick(10);
};

const ID1 = "aB3dE5fG7hJ9kL1mN3";
const ID2 = "pQ5rS7tU9vW1xY3zA5";
const gif = (id: string, title: string, host = "media1.giphy.com", w = 300, h = 200) => ({
  id, title,
  images: {
    fixed_height: { url: `https://${host}/media/${id}/200.gif?cid=1a2b3c4d&rid=200.gif&ct=g`, width: String(w), height: String(h) },
    fixed_height_small: { url: `https://${host}/media/${id}/100.gif?cid=1a2b3c4d&rid=100.gif&ct=g`, width: String(w / 2), height: String(h / 2) },
  },
});
const tiles = () => [...doc().querySelectorAll<HTMLButtonElement>("[data-gif-result]")];

test("the composer's picker: Emote | Emoji | Gif, and no GIF button beside the box", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: false };
  const m = await mount();
  assert.equal(m.host.querySelector("[data-gif-button]"), null, "a GIF button is still drawn");
  assert.equal(m.host.querySelector('button[aria-label="GIFs"]'), null, "a GIF button is still drawn");
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji", "Gif"]);
  await m.done();
});

test("without a GIPHY key: no Gif tab", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: null };
  me = { supporter: true };
  const reads = roomReads;
  const m = await mount();
  assert.ok(roomReads > reads, "vacuity: the room was read");
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji"]);
  await m.done();
});

test("the room's GIFs off: no Gif tab, even for a Supporter", async () => {
  room = { gifMode: "off", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: true };
  const reads = roomReads;
  const m = await mount();
  assert.ok(roomReads > reads, "vacuity: the room was read");
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji"]);
  await m.done();
});

test("subscribers only: no Gif tab for a viewer without a subscription; there for a Supporter; there for anyone once the room says everyone", async () => {
  room = { gifMode: "subscribers", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: false };
  const viewer = await mount();
  await openPicker(viewer.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji"], "a viewer without a subscription was offered GIFs");
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:chat-settings", { detail: { gifMode: "everyone" } })); });
  assert.deepEqual(tabNames(), ["Emote", "Emoji", "Gif"], "the room turned GIFs on for everyone and the tab did not come");
  await viewer.done();
  me = { supporter: true };
  const sub = await mount();
  await openPicker(sub.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji", "Gif"], "a Supporter has no Gif tab");
  await sub.done();
});

test("the Gif tab: nothing asked before it opens; trending first, then the typed search; GIPHY's mark; the room's rating", async () => {
  room = { gifMode: "everyone", gifRating: "g", giphyKey: "test-key" };
  me = { supporter: false };
  asked = [];
  giphy = (url) => Response.json({ data: url.pathname.endsWith("/trending") ? [gif(ID1, "Wave Hello GIF")] : [gif(ID2, "Happy Cat GIF")] });
  const m = await mount();
  await openPicker(m.host);
  assert.deepEqual(asked, [], "GIPHY was asked before the Gif tab opened");
  await openGifTab();
  assert.equal(asked.length, 1);
  const t = new URL(asked[0]!);
  assert.equal(t.origin + t.pathname, "https://api.giphy.com/v1/gifs/trending");
  assert.equal(t.searchParams.get("api_key"), "test-key");
  assert.equal(t.searchParams.get("rating"), "g");
  assert.equal(t.searchParams.get("offset"), null);
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [ID1]);
  assert.equal(doc().querySelector("[data-giphy-mark]")?.textContent, "Powered by GIPHY");
  const box = doc().querySelector<HTMLInputElement>('input[placeholder="Search GIPHY"]')!;
  assert.ok(box, "no search box");

  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setValue.call(box, "happy cat"); box.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await tick(100);
  assert.equal(asked.length, 1, "a search was asked before typing paused");
  await tick(400);
  assert.equal(asked.length, 2);
  const s = new URL(asked[1]!);
  assert.equal(s.pathname, "/v1/gifs/search");
  assert.equal(s.searchParams.get("q"), "happy cat");
  assert.equal(s.searchParams.get("rating"), "g");
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [ID2]);
  assert.ok(asked.every((a) => new URL(a).hostname === "api.giphy.com"), "a call went somewhere other than GIPHY's search");

  // GIPHY refuses (the hour's limit): the tab says so.
  giphy = () => new Response("{}", { status: 429 });
  await act(async () => { setValue.call(box, "dogs"); box.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await tick(450);
  assert.equal(doc().querySelector("[data-gif-state]")?.textContent, "GIPHY refused the search");
  assert.equal(tiles().length, 0);
  // Back to a query already answered: from memory, nothing asked again.
  const before = asked.length;
  await act(async () => { setValue.call(box, "happy cat"); box.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await tick(450);
  assert.equal(asked.length, before, "an answered query was asked again");
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [ID2]);
  // Away to the Emote tab and back: the held answer, nothing asked.
  const emoteTab = [...doc().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Emote")!;
  await act(async () => { emoteTab.click(); });
  await openGifTab();
  assert.equal(asked.length, before, "the trending page was asked again after a tab switch");
  await m.done();
});

test("each GIF keeps its own shape, never cropped, two to a row; an image loads only once scrolled near", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: false };
  const shapes: [number, number][] = [[400, 200], [200, 200], [150, 300], [356, 200], [500, 200]];
  giphy = () => Response.json({ data: shapes.map(([w, h], i) => gif(`id${i}abcdefghijklmn`, `G${i}`, "media1.giphy.com", w, h)) });
  const m = await mount();
  await openPicker(m.host);
  await openGifTab();
  const all = tiles();
  assert.equal(all.length, 5);
  shapes.forEach(([w, h], i) => {
    const b = all[i]!;
    // jsdom drops `aspect-ratio` (its CSS model predates it); the row share and the height cap both
    // carry the shape, and the headless look shows the box itself.
    assert.equal(Number(b.style.flexGrow), w / h, `tile ${i} does not share its row by its shape`);
    assert.equal(b.style.maxWidth, `${Math.round(112 * w / h)}px`, `tile ${i} is not capped at its shape`);
    assert.match(b.querySelector("img")!.className, /object-contain/);
    assert.doesNotMatch(b.querySelector("img")!.className, /object-cover/);
  });
  const rows = new Set(all.map((b) => b.parentElement));
  assert.equal(rows.size, 3, "not two to a row");
  // Not scrolled near: no image asked yet.
  const img = all[4]!.querySelector("img")!;
  assert.equal(img.getAttribute("src"), null, "an image loaded before it was scrolled near");
  await act(async () => { io.show(all[4]!); });
  assert.equal(img.getAttribute("src"), gif("x", "").images.fixed_height_small.url.replace("/x/", `/id4abcdefghijklmn/`));
  assert.equal(img.getAttribute("referrerpolicy"), "no-referrer");
  await m.done();
});

test("one call per search, for as many as one call brings; scrolling through them asks nothing more", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: false };
  asked = [];
  giphy = () => Response.json({ data: Array.from({ length: 50 }, (_, i) => gif(`p${i}xxxxxxxxxxxxxxxxx`, `T${i}`)) });
  const m = await mount();
  await openPicker(m.host);
  await openGifTab();
  assert.equal(asked.length, 1);
  assert.equal(new URL(asked[0]!).searchParams.get("limit"), "50");
  assert.equal(tiles().length, 50);
  // Scroll the whole list into view, every element the page watches.
  await act(async () => { for (const el of io.observed()) io.show(el); });
  await tick(10);
  assert.ok(tiles().every((b) => b.querySelector("img")!.getAttribute("src")), "vacuity: the list was scrolled through");
  assert.equal(asked.length, 1, "the GIF service was asked again on scroll");
  await m.done();
});

test("a search still on its way when the tab is left shows its GIFs on return, with no second call", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  me = { supporter: false };
  asked = [];
  let release: () => void = () => {};
  giphy = () => new Promise<Response>((res) => { release = () => res(Response.json({ data: [gif(ID1, "Wave Hello GIF")] })); });
  const m = await mount();
  await openPicker(m.host);
  await openGifTab();
  assert.equal(asked.length, 1);
  assert.equal(tiles().length, 0, "vacuity: nothing has come yet");
  const emoteTab = [...doc().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Emote")!;
  await act(async () => { emoteTab.click(); });
  await openGifTab(); // back while the search is still on its way
  assert.equal(asked.length, 1, "the search was asked a second time");
  await act(async () => { release(); });
  await tick(10);
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [ID1], "the answer never reached the tab");
  // And an answer that lands while the tab is away is there on return.
  giphy = () => new Promise<Response>((res) => { release = () => res(Response.json({ data: [gif(ID2, "Happy Cat GIF")] })); });
  const box = doc().querySelector<HTMLInputElement>('input[placeholder="Search GIPHY"]')!;
  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setValue.call(box, "cats"); box.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await tick(450);
  assert.equal(asked.length, 2);
  await act(async () => { emoteTab.click(); });
  await act(async () => { release(); });
  await tick(10);
  await openGifTab();
  assert.equal(asked.length, 2, "a call was made on return");
  assert.equal(doc().querySelector<HTMLInputElement>('input[placeholder="Search GIPHY"]')!.value, "cats", "the tab forgot its search");
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [ID2], "the tab does not show its current search");
  await m.done();
});

test("a pick goes out at once as its own line: the bracketed title and the one GIF, at the address GIPHY gave", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  giphy = () => Response.json({ data: [gif(ID2, "Happy Cat GIF")] });
  const m = await mount();
  await openPicker(m.host);
  await openGifTab();
  await act(async () => { tiles()[0]!.click(); });
  await tick(10);
  assert.deepEqual(m.sent, [{
    text: "[Happy Cat GIF]",
    gifs: { "[Happy Cat GIF]": { id: ID2, url: gif(ID2, "").images.fixed_height.url, w: 300, h: 200 } },
  }]);
  assert.equal(doc().querySelector("[data-gif-picker]"), null, "the picker stayed open after the GIF went");
  await m.done();
});

test("a result at an address the GIF rule refuses is not sent, and the tab says so", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key" };
  giphy = () => Response.json({ data: [gif(ID1, "Odd One", "media.example.test")] });
  const m = await mount();
  await openPicker(m.host);
  await openGifTab();
  await act(async () => { tiles()[0]!.click(); });
  await tick(10);
  assert.deepEqual(m.sent, []);
  assert.equal(doc().querySelector("[data-gif-label]")?.textContent, "That GIF can't be sent");
  await m.done();
});

// ── KLIPY as the install's GIF service (gifs.provider = klipy) ──────────────────
// The same tab against KLIPY's own API (a stand-in answer here): its address carries the app key in
// the path, one call of 50, the room's rating as KLIPY's content filter; the box reads "Search
// KLIPY", as KLIPY's terms ask; an advertisement in the answer is never shown; a pick sends the GIF
// at KLIPY's address. With KLIPY chosen only KLIPY's key opens the tab.
const KID1 = "8041071659142944";
const KID2 = "8041071659142945";
const kgif = (id: string, title: string, host = "static.klipy.com", w = 220, h = 160) => ({
  id: Number(id), slug: `${title.toLowerCase().replace(/\W+/g, "-")}-1`, title, type: "gif",
  file: {
    md: { gif: { url: `https://${host}/ii/abc/14/af/md${id}.gif`, width: w * 2, height: h * 2 } },
    sm: {
      gif: { url: `https://${host}/ii/abc/14/af/sm${id}.gif`, width: w, height: h },
      webp: { url: `https://${host}/ii/abc/14/af/sm${id}.webp`, width: w, height: h },
    },
  },
});
const klipyAnswer = (items: unknown[]) => Response.json({ result: true, data: { data: items, current_page: 1, per_page: 50, has_next: true } });

test("KLIPY chosen: trending then search at KLIPY's address, 50 in one call, the rating as its content filter, \"Search KLIPY\", an ad dropped", async () => {
  room = { gifMode: "everyone", gifRating: "pg-13", giphyKey: null, gifProvider: "klipy", klipyKey: "klipy-test-key" };
  me = { supporter: false };
  asked = [];
  const ad = { type: "ad", content: "<div>an advert</div>", width: 300, height: 250 };
  giphy = (url) => klipyAnswer(url.pathname.endsWith("/trending") ? [kgif(KID1, "Wave Hello"), ad] : [ad, kgif(KID2, "Happy Cat")]);
  const m = await mount();
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji", "Gif"]);
  await openGifTab();
  assert.equal(asked.length, 1);
  const t = new URL(asked[0]!);
  assert.equal(t.origin + t.pathname, "https://api.klipy.com/api/v1/klipy-test-key/gifs/trending");
  assert.equal(t.searchParams.get("per_page"), "50");
  assert.equal(t.searchParams.get("content_filter"), "low");
  assert.equal(t.searchParams.get("customer_id"), null, "a person id went to KLIPY");
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [KID1], "the ad was shown, or the GIF was not");
  assert.equal(doc().querySelector("[data-giphy-mark]")?.textContent, "Powered by KLIPY");
  const box = doc().querySelector<HTMLInputElement>('input[placeholder="Search KLIPY"]');
  assert.ok(box, "the search box does not read Search KLIPY");
  assert.equal(doc().querySelector('input[placeholder="Search GIPHY"]'), null);

  const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setValue.call(box, "happy cat"); box.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await tick(450);
  assert.equal(asked.length, 2);
  const s = new URL(asked[1]!);
  assert.equal(s.origin + s.pathname, "https://api.klipy.com/api/v1/klipy-test-key/gifs/search");
  assert.equal(s.searchParams.get("q"), "happy cat");
  assert.deepEqual(tiles().map((b) => b.dataset.gifResult), [KID2]);
  assert.ok(asked.every((a) => new URL(a).hostname === "api.klipy.com"), "a call went somewhere other than KLIPY");
  // The shown image is KLIPY's small WebP; it loads with no referrer.
  await act(async () => { for (const el of io.observed()) io.show(el); });
  const img = tiles()[0]!.querySelector("img")!;
  assert.equal(img.getAttribute("src"), kgif(KID2, "Happy Cat").file.sm.webp.url);
  assert.equal(img.getAttribute("referrerpolicy"), "no-referrer");
  // A pick: the line carries KLIPY's GIF address and size.
  await act(async () => { tiles()[0]!.click(); });
  await tick(10);
  assert.deepEqual(m.sent, [{
    text: "[Happy Cat]",
    gifs: { "[Happy Cat]": { id: KID2, url: kgif(KID2, "Happy Cat").file.sm.gif.url, w: 220, h: 160 } },
  }]);
  await m.done();
});

test("each room rating maps to KLIPY's content filter", async () => {
  for (const [rating, filter] of [["g", "high"], ["pg", "medium"], ["pg-13", "low"], ["r", "off"]] as const) {
    room = { gifMode: "everyone", gifRating: rating, giphyKey: null, gifProvider: "klipy", klipyKey: "klipy-test-key" };
    asked = [];
    giphy = () => klipyAnswer([kgif(KID1, "Wave Hello")]);
    const m = await mount();
    await openPicker(m.host);
    await openGifTab();
    assert.equal(new URL(asked[0]!).searchParams.get("content_filter"), filter, `rating ${rating}`);
    await m.done();
  }
});

test("KLIPY chosen without a KLIPY key: no Gif tab, even with a GIPHY key set", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key", gifProvider: "klipy", klipyKey: null };
  me = { supporter: true };
  asked = [];
  const reads = roomReads;
  const m = await mount();
  assert.ok(roomReads > reads, "vacuity: the room was read");
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji"]);
  assert.deepEqual(asked, []);
  await m.done();
});

test("GIPHY chosen: a KLIPY key alone opens no Gif tab", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: null, gifProvider: "giphy", klipyKey: "klipy-test-key" };
  me = { supporter: true };
  const m = await mount();
  await openPicker(m.host);
  assert.deepEqual(tabNames(), ["Emote", "Emoji"]);
  await m.done();
});
