// A GIF in the live chat: the row draws the GIF where the line's placeholder sits, at the exact
// address and with no referrer, unless the room's GIF mode is off or the person turned Show GIFs off;
// then the line reads as its text. Rendered through the real ChatMessage, with the switches read the
// way a chat list reads them (useShowGifs: the room's mode from /api/mod/slowmode and the live
// `chat_settings` event, the person's from their settings).
//
// Run: node --test app/features/chat/chatGifs.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}
// The room's mode, as /api/mod/slowmode answers it; `asks` counts the reads.
let answer: () => Promise<Response> = async () => Response.json({ slowModeSeconds: 0, gifMode: "everyone" });
let asks = 0;
(globalThis as unknown as { fetch: unknown }).fetch = () => { asks++; return answer(); };
const { default: ChatMessage } = await import("./ChatMessage.tsx");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
// chatGifs keeps the room's mode once per page: each case below that needs a page that has not read it
// yet takes a fresh copy of the module (the row itself draws from the flag it is handed).
// The shared .tsx loader (testTsx.ts) matches a bare path, so a copy's `?page=N` is transpiled here.
nodeModule.registerHooks({
  load(url, context, nextLoad) {
    if (!/\/chatGifs\.tsx\?page=\d+$/.test(url)) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(fileURLToPath(url.slice(0, url.indexOf("?"))), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    }).outputText;
    return { format: "module", source, shortCircuit: true };
  },
});
let copies = 0;
const freshShowGifs = async () =>
  (await import(`../../lib/chatGifs.tsx?page=${++copies}`) as typeof import("../../lib/chatGifs.tsx")).useShowGifs;
const useShowGifs = await freshShowGifs();

type Msg = Parameters<typeof ChatMessage>[0]["msg"];

const ID = "joSNxeswxuc74Juo8X";
const URL1 = `https://media4.giphy.com/media/${ID}/giphy.gif?cid=ecf05e47a1b2c3d4&rid=giphy.gif&ct=g`;
const TEXT = "[Y A Y Yes GIF by Made Up Studio ]";
const LINE = {
  id: 71, platform: "twitch", username: "Casey", publicId: "p-casey", message: `so good ${TEXT}`, ts: 1,
  isMod: false, isVip: false, isMember: false, gifs: { [TEXT]: { id: ID, url: URL1, w: 480, h: 270 } },
} as unknown as Msg;

function List({ msg }: { msg: Msg }) {
  const showGifs = useShowGifs();
  return React.createElement(ChatMessage, { msg, emotes: {}, showGifs });
}

const host = dom.window.document.createElement("div");
dom.window.document.body.appendChild(host);
const root = createRoot(host);
test.after(async () => { await act(async () => { root.unmount(); }); host.remove(); resetStorage(); });

async function show(msg: Msg = LINE) {
  await act(async () => { root.render(React.createElement(List, { msg })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const img = () => host.querySelector("[data-chat-gif] img");
const fire = async (type: string, detail: unknown) => {
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(type, { detail })); });
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

/** A chat list on its own page copy: mounted, and its img check. */
function mountList(useHook: () => boolean) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const r = createRoot(el);
  const Row = () => React.createElement(ChatMessage, { msg: LINE, emotes: {}, showGifs: useHook() });
  act(() => { r.render(React.createElement(Row)); });
  return {
    img: () => el.querySelector("[data-chat-gif] img"),
    text: () => el.textContent ?? "",
    done: async () => { await act(async () => { r.unmount(); }); el.remove(); },
  };
}

test("a room set to off: the server render and the first rows draw the text, and so does every row after the read", async () => {
  answer = async () => Response.json({ slowModeSeconds: 0, gifMode: "off" });
  const use = await freshShowGifs();
  const Row = () => React.createElement(ChatMessage, { msg: LINE, emotes: {}, showGifs: use() });
  const html = renderToString(React.createElement(Row));
  assert.doesNotMatch(html, /<img[^>]+giphy/, "the server render carries the GIF");
  assert.ok(html.includes("Y A Y Yes GIF"), "the server render lost the text");
  const list = mountList(use);
  assert.equal(list.img(), null, "a GIF was drawn before the room's mode was read");
  assert.ok(list.text().includes(TEXT));
  await settle();
  assert.equal(list.img(), null, "a GIF was drawn after the room answered off");
  await list.done();
});

test("a failed read draws the text, and a later mount asks again", async () => {
  answer = async () => { throw new Error("offline"); };
  const use = await freshShowGifs();
  const before = asks;
  const first = mountList(use);
  await settle();
  assert.equal(asks - before, 1, "vacuity: the mode was asked once");
  assert.equal(first.img(), null, "a GIF was drawn with the room's mode unknown");
  await first.done();
  answer = async () => new Response("nope", { status: 503 });
  const second = mountList(use);
  await settle();
  assert.equal(asks - before, 2, "the next mount did not ask again after a failed read");
  assert.equal(second.img(), null, "a GIF was drawn after a refused read");
  await second.done();
  answer = async () => Response.json({ slowModeSeconds: 0, gifMode: "everyone" });
  const third = mountList(use);
  await settle();
  assert.equal(asks - before, 3, "a refused read was not asked again");
  assert.ok(third.img(), "the GIF did not come once the room answered");
  await third.done();
});

test("the room answers everyone: after the read the row draws the GIF at the exact address, with no referrer, in a box of fixed height", async () => {
  answer = async () => Response.json({ slowModeSeconds: 0, gifMode: "everyone" });
  await show();
  const el = img();
  assert.ok(el, "no GIF drawn");
  assert.equal(el.getAttribute("src"), URL1, "the address was changed");
  assert.equal(el.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(el.getAttribute("alt"), TEXT);
  assert.equal(el.getAttribute("loading"), "lazy");
  const box = host.querySelector("[data-chat-gif]") as HTMLElement;
  assert.equal(box.style.height, "calc(112px * var(--chat-gif-scale, 1))", "112 px times the person's GIF size (1 unless set)");
  assert.equal(box.style.aspectRatio, "480 / 270", "the width follows the GIF's own proportions");
  assert.ok(!host.textContent?.includes(TEXT), "the placeholder text is still shown beside the GIF");
  assert.ok(host.textContent?.includes("so good"), "the words around it are kept");
});

test("the room's GIF mode off: the line reads as its text, and on again draws the GIF", async () => {
  await fire("bb:chat-settings", { gifMode: "off" });
  assert.equal(img(), null, "a GIF was drawn while the room's mode is off");
  assert.ok(host.textContent?.includes(TEXT));
  await fire("bb:chat-settings", { slowModeSeconds: 5 });
  assert.equal(img(), null, "a slow-mode change alone turned GIFs back on");
  await fire("bb:chat-settings", { gifMode: "subscribers" });
  assert.ok(img(), "the GIF did not come back when the room turned GIFs on");
});

test("a chat_settings frame's GIF rating and gap move the page's copy; what it does not carry stays", async () => {
  answer = async () => Response.json({ slowModeSeconds: 0, gifMode: "everyone", gifRating: "pg", gifGapSeconds: 30, giphyKey: "k" });
  const mod = await import(`../../lib/chatGifs.tsx?page=${++copies}`) as typeof import("../../lib/chatGifs.tsx");
  let seen: ReturnType<typeof mod.useGifRoom> | null = null;
  const el = dom.window.document.createElement("div");
  const r = createRoot(el);
  const Probe = () => { seen = mod.useGifRoom(); return null; };
  await act(async () => { r.render(React.createElement(Probe)); });
  await settle();
  assert.deepEqual(seen, { mode: "everyone", rating: "pg", provider: "giphy", key: "k", gap: 30 }, "the first read");
  await fire("bb:chat-settings", { gifRating: "g" });
  assert.deepEqual(seen, { mode: "everyone", rating: "g", provider: "giphy", key: "k", gap: 30 });
  await fire("bb:chat-settings", { gifGapSeconds: 0 });
  assert.deepEqual(seen, { mode: "everyone", rating: "g", provider: "giphy", key: "k", gap: 0 });
  await fire("bb:chat-settings", { gifMode: "subscribers", gifGapSeconds: 90, gifRating: "r" });
  assert.deepEqual(seen, { mode: "subscribers", rating: "r", provider: "giphy", key: "k", gap: 90 });
  await fire("bb:chat-settings", { gifRating: "x", gifGapSeconds: -5 });
  assert.deepEqual(seen, { mode: "subscribers", rating: "r", provider: "giphy", key: "k", gap: 90 }, "a value off the setting's list was taken");
  await act(async () => { r.unmount(); });
});

test("the person's Show GIFs off: the line reads as its text", async () => {
  dom.window.localStorage.setItem("chatStyle_gifs", "0");
  await fire("bb:setting", "chatStyle_gifs");
  assert.equal(img(), null, "a GIF was drawn with Show GIFs off");
  assert.ok(host.textContent?.includes(TEXT));
  dom.window.localStorage.removeItem("chatStyle_gifs");
  await fire("bb:setting", "chatStyle_gifs");
  assert.ok(img());
});

test("GIF size: the person's setting scales the box from 50% to 150%; the default is today's 112 px", async () => {
  const { applyEffect, DEFAULTS, ENTRIES } = await import("../../lib/settingsRegistry.ts");
  assert.equal(DEFAULTS.gifScale, 1, "the default is not 100%");
  const c = ENTRIES.gifScale.control as { label: string; min: number; max: number; fromSlider: (n: number) => number };
  assert.equal(c.label, "GIF size");
  assert.deepEqual([c.fromSlider(c.min), c.fromSlider(c.max)], [0.5, 1.5]);
  const ctx = { get: <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k] };
  const html = dom.window.document.documentElement;
  await show();
  const box = host.querySelector("[data-chat-gif]") as HTMLElement;
  assert.match(box.style.height, /^calc\(112px \* var\(--chat-gif-scale, 1\)\)$/, "the box does not read the setting");
  applyEffect("gifScale", 1.5, ctx);
  assert.equal(html.style.getPropertyValue("--chat-gif-scale"), "1.5");
  applyEffect("gifScale", 1, ctx);
  assert.equal(html.style.getPropertyValue("--chat-gif-scale"), "1");
});

test("an address outside the rule is drawn as its text", async () => {
  await show({ ...LINE, id: 72, gifs: { [TEXT]: { id: ID, url: `https://evil.example/media/${ID}/giphy.gif` } } } as unknown as Msg);
  assert.equal(img(), null);
  assert.ok(host.textContent?.includes(TEXT));
});

test("a KLIPY GIF is drawn at its exact address; a look-alike KLIPY host is drawn as text", async () => {
  const klipy = "https://static1.klipy.com/ii/935d7ab9/14/af/y6iepZM7.gif";
  await show({ ...LINE, id: 73, gifs: { [TEXT]: { id: "8041071659142944", url: klipy } } } as unknown as Msg);
  assert.equal(img()?.getAttribute("src"), klipy, "a KLIPY GIF was not drawn");
  await show({ ...LINE, id: 74, gifs: { [TEXT]: { id: "8041071659142944", url: "https://static1.klipy.com.evil.example/ii/y6iepZM7.gif" } } } as unknown as Msg);
  assert.equal(img(), null, "a look-alike host was drawn");
  assert.ok(host.textContent?.includes(TEXT));
});
