// The Community composer's Gif tab (rooms, threads, DMs; MatrixInput hands the picker useMatrixGif's
// source for the box's room), rendered for real in the picker with a stand-in Matrix client: offered
// by the live chat's "may send" answer
// (a GIPHY key, the room's mode, and under `subscribers` a Supporter or staff); a pick sends at once an
// m.text whose body is the GIPHY address and whose field holds the GIF, in the box's thread when it has
// one; the room's seconds between GIFs are kept by the page (staff exempt); a failed send starts no
// wait. GIPHY here is a stand-in answer.
//
// chatGifs reads the room once per page and useMatrixGif keeps the page's last GIF, so each case
// mounts its own copies (`?page=N`), as a freshly loaded page would.
//
// Run: systemd-run --user --scope -p MemoryMax=3G env -u DATABASE_URL node --test app/components/matrixGifTab.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import { installResizeObserverStub, installRafStub, installIntersectionObserverStub } from "../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
installIntersectionObserverStub();

type Room = { gifMode: string; gifRating: string; giphyKey: string | null; gifGapSeconds: number };
let room: Room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key", gifGapSeconds: 30 };
let me: { supporter: boolean; isAdmin?: boolean; isMod?: boolean; matrixId?: string | null } = { supporter: false };
(globalThis as unknown as { fetch: unknown }).fetch = async (input: string | URL) => {
  const url = new URL(String(input), "https://site.test");
  if (url.hostname === "api.giphy.com") return Response.json({ data: [gif(ID1, "Wave Hello GIF")] });
  if (url.pathname === "/api/mod/slowmode") return Response.json({ slowModeSeconds: 0, exempt: false, ...room });
  if (url.pathname === "/api/me") return Response.json({ matrixId: "@robin:site.test", ...me });
  return Response.json({});
};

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
    const q = /\/useMatrixGif\.ts(\?page=\d+)$/.exec(context.parentURL ?? "")?.[1];
    return q && specifier === "@/app/lib/chatGifs" ? { ...r, url: r.url + q } : r;
  },
  load(url, context, next) {
    if (!/\/(useMatrixGif\.ts|chatGifs\.tsx)\?page=\d+$/.test(url)) return next(url, context);
    return { format: "module", source: transpile(url), shortCircuit: true };
  },
});
const { BadgesProvider } = await import("../lib/BadgesContext.tsx");
const { createRoot } = await import("react-dom/client");
const { default: EmotePicker } = await import("./EmotePicker.tsx");
test.after(() => resetStorage());

const ID1 = "aB3dE5fG7hJ9kL1mN3";
const gif = (id: string, title: string) => ({
  id, title,
  images: {
    fixed_height: { url: `https://media1.giphy.com/media/${id}/200.gif?cid=1a2b3c4d&rid=200.gif&ct=g`, width: "300", height: "200" },
    fixed_height_small: { url: `https://media1.giphy.com/media/${id}/100.gif?cid=1a2b3c4d&rid=100.gif&ct=g`, width: "150", height: "100" },
  },
});
const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const label = () => dom.window.document.querySelector("[data-gif-label]")?.textContent ?? "";
const tile = () => dom.window.document.querySelector<HTMLButtonElement>("[data-gif-result]");

type SentEv = { roomId: string; type: string; content: Record<string, unknown> };
const mounted: (() => Promise<void>)[] = [];
test.afterEach(async () => { for (const d of mounted.splice(0)) await d(); });

async function mount(opts: { thread?: { rootId: string; latestId: () => string }; fail?: () => boolean } = {}) {
  const { useMatrixGif } = await import(`./useMatrixGif.ts?page=${++page}`) as typeof import("./useMatrixGif.ts");
  const sent: SentEv[] = [];
  const onSent: string[] = [];
  const client = {
    sendEvent: async (roomId: string, type: string, content: Record<string, unknown>) => {
      if (opts.fail?.()) throw new Error("homeserver down");
      sent.push({ roomId, type, content });
      return { event_id: `$e${sent.length}` };
    },
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  // The Community box's picker, as MatrixInput wires it: the shared picker with the box's Gif source.
  const room = { roomId: "!lobby:site.test" };
  function Box() {
    const anchorRef = React.useRef<HTMLButtonElement>(null);
    const [open, setOpen] = React.useState(true);
    const gif = useMatrixGif({ client: client as never, room: room as never, thread: opts.thread, onSent: (id: string) => onSent.push(id) });
    return React.createElement(React.Fragment, null,
      React.createElement("button", { ref: anchorRef, "data-open": "", onClick: () => setOpen(true) }),
      open && React.createElement(EmotePicker, { anchorRef, emotes: {}, emoji: true, gif, onSelect: () => {}, onClose: () => setOpen(false) }));
  }
  await act(async () => {
    root.render(React.createElement(BadgesProvider, null, React.createElement(Box)));
  });
  let up = true;
  const done = async () => { if (!up) return; up = false; await act(async () => { root.unmount(); }); host.remove(); };
  mounted.push(done);
  await tick(20);
  const gifTab = () => [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Gif") ?? null;
  /** Opens the picker's Gif tab and picks the one result. */
  const pick = async () => {
    if (!dom.window.document.querySelector("[data-gif-picker]")) {
      await act(async () => { host.querySelector<HTMLButtonElement>("[data-open]")!.click(); });
      await act(async () => { gifTab()!.click(); });
      await tick(10);
    }
    await act(async () => { tile()!.click(); });
    await tick(10);
  };
  return { sent, onSent, button: gifTab, pick, done };
}

test("the Gif tab is offered by the live chat's answer: no key or off, none; subscribers, a Supporter or staff only; everyone, anyone signed in", async () => {
  const cases: [Room, typeof me, boolean][] = [
    [{ ...room, gifMode: "everyone", giphyKey: null }, { supporter: true }, false],
    [{ ...room, gifMode: "off", giphyKey: "test-key" }, { supporter: true }, false],
    [{ ...room, gifMode: "subscribers", giphyKey: "test-key" }, { supporter: false }, false],
    [{ ...room, gifMode: "subscribers", giphyKey: "test-key" }, { supporter: true }, true],
    [{ ...room, gifMode: "subscribers", giphyKey: "test-key" }, { supporter: false, isMod: true }, true],
    [{ ...room, gifMode: "everyone", giphyKey: "test-key" }, { supporter: false }, true],
    [{ ...room, gifMode: "everyone", giphyKey: "test-key" }, { supporter: false, matrixId: null }, false],
  ];
  for (const [r, who, shown] of cases) {
    room = r; me = who;
    const m = await mount();
    assert.equal(!!m.button(), shown, JSON.stringify({ r, who }));
    await m.done();
  }
});

test("a pick sends the GIPHY address as an m.text with the GIF in its field; in a thread, with the thread's relation", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key", gifGapSeconds: 0 };
  me = { supporter: false };
  const url = gif(ID1, "").images.fixed_height.url;
  const m = await mount();
  await m.pick();
  assert.deepEqual(m.sent, [{
    roomId: "!lobby:site.test", type: "m.room.message",
    content: { msgtype: "m.text", body: url, "io.blackbranch.gif": { id: ID1, url, w: 300, h: 200, title: "[Wave Hello GIF]" } },
  }]);
  assert.deepEqual(m.onSent, ["$e1"]);
  assert.equal(dom.window.document.querySelector("[data-gif-picker]"), null, "the picker stayed open after the GIF went");
  await m.done();

  const t = await mount({ thread: { rootId: "$root", latestId: () => "$latest" } });
  await t.pick();
  const rel = t.sent[0]!.content["m.relates_to"] as Record<string, unknown>;
  assert.equal(rel.rel_type, "m.thread");
  assert.equal(rel.event_id, "$root");
  await t.done();
});

test("the room's seconds between GIFs: the second inside the wait is refused with the wait; staff are not held; a failed send starts none", async () => {
  room = { gifMode: "everyone", gifRating: "pg", giphyKey: "test-key", gifGapSeconds: 30 };
  me = { supporter: false };
  const m = await mount();
  await m.pick();
  assert.equal(m.sent.length, 1);
  await m.pick();
  assert.equal(m.sent.length, 1, "a GIF inside the wait was sent");
  assert.match(label(), /^Wait \d+s$/);
  await m.done();

  me = { supporter: false, isMod: true };
  const mod = await mount();
  await mod.pick();
  await mod.pick();
  assert.equal(mod.sent.length, 2, "a moderator was held to the wait");
  await mod.done();

  me = { supporter: false };
  let fails = 1;
  const f = await mount({ fail: () => fails-- > 0 });
  await f.pick();
  assert.equal(f.sent.length, 0);
  assert.equal(label(), "Not sent");
  await f.pick();
  assert.equal(f.sent.length, 1, "a failed send started the wait");
  await f.done();
});
