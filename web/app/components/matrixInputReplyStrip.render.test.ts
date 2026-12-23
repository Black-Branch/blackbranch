// The Community box with Reply pressed (the strip up, as the timeline holds it): a GIF picked goes
// out as it always did, not as a reply, and leaves the strip up; files sent answer the message and
// clear the strip. The real MatrixInput, the real picker and its Gif tab, on a stub client (the
// MatrixClientContext shim as matrixInputStaging.render.test.ts does it); GIPHY is a stand-in answer.
// The harness stands for Timeline.tsx: its strip state, `reply` read from it, `onFilesSent` clearing it.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=6G node --test app/components/matrixInputReplyStrip.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import { installResizeObserverStub, installRafStub, installIntersectionObserverStub } from "../lib/testTsx.ts";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REAL_CTX = pathToFileURL(path.join(WEB, "app", "lib", "MatrixClientContext.tsx")).href;
const SHIM = "data:text/javascript," + encodeURIComponent(
  `export * from ${JSON.stringify(REAL_CTX)};\nexport function useMatrixClient() { return globalThis.__replyStripCtx; }\n`);
type Hooks = { resolve(s: string, c: unknown, next: (s: string, c: unknown) => unknown): unknown };
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("file:") && /(^|\/)MatrixClientContext(\.tsx)?$/.test(specifier)) return { url: SHIM, shortCircuit: true };
    return next(specifier, context);
  },
});

installResizeObserverStub();
installRafStub();
installIntersectionObserverStub();
(globalThis as unknown as { Image: unknown }).Image = class {
  naturalWidth = 64; naturalHeight = 48; onload: (() => void) | null = null; onerror: (() => void) | null = null;
  set src(_v: string) { queueMicrotask(() => this.onload?.()); }
};

const ID = "aB3dE5fG7hJ9kL1mN3";
(globalThis as unknown as { fetch: unknown }).fetch = async (input: string | URL) => {
  const url = new URL(String(input), "https://site.test");
  if (url.hostname === "api.giphy.com") {
    return Response.json({ data: [{ id: ID, title: "Wave Hello GIF", images: {
      fixed_height: { url: `https://media1.giphy.com/media/${ID}/200.gif?cid=1a2b3c4d&rid=200.gif&ct=g`, width: "300", height: "200" },
      fixed_height_small: { url: `https://media1.giphy.com/media/${ID}/100.gif?cid=1a2b3c4d&rid=100.gif&ct=g`, width: "150", height: "100" },
    } }] });
  }
  if (url.pathname === "/api/mod/slowmode") return Response.json({ slowModeSeconds: 0, exempt: false, gifMode: "everyone", gifRating: "pg", giphyKey: "test-key", gifGapSeconds: 0 });
  if (url.pathname === "/api/me") return Response.json({ matrixId: "@me:site.test", supporter: true });
  return Response.json({});
};

const sent: Record<string, unknown>[] = [];
(globalThis as unknown as { __replyStripCtx: unknown }).__replyStripCtx = {
  client: {
    getUserId: () => "@me:site.test",
    getMediaConfig: async () => ({ "m.upload.size": 10 * 1024 * 1024 }),
    uploadContent: async () => ({ content_uri: "mxc://site.test/m1" }),
    sendEvent: async (_roomId: string, _type: string, content: Record<string, unknown>) => { sent.push(content); return { event_id: `$e${sent.length}` }; },
    on: () => {}, off: () => {}, removeListener: () => {},
  },
  status: "ready", startClient: async () => {}, retry: () => {},
  pendingVerification: null, clearPendingVerification: () => {}, matrixId: "@me:site.test", identityKnown: true,
};

const { MatrixInput } = await import("./MatrixInput.tsx");
const { BadgesProvider } = await import("../lib/BadgesContext.tsx");
const { createRoot } = await import("react-dom/client");

const ROOM = { roomId: "!general:site.test", currentState: { getStateEvents: () => [] } };
const ASKED = { eventId: "$asked:site.test", senderUserId: "@alex:site.test" };
const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

test("Reply pressed: a GIF picked leaves the strip up and is no reply; files sent answer the message and clear it", async () => {
  resetStorage();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  function Harness() {
    const [value, setValue] = React.useState("");
    const [replying, setReplying] = React.useState(true);
    const reply = React.useCallback(() => (replying ? ASKED : undefined), [replying]);
    return React.createElement("div", null,
      replying && React.createElement("div", { "data-strip": "" }, "Replying to alex"),
      React.createElement(MatrixInput as never, {
        value, onChange: setValue, onSubmit: () => {}, room: ROOM, reply, onFilesSent: () => setReplying(false),
      }));
  }
  await act(async () => { root.render(React.createElement(BadgesProvider, null, React.createElement(Harness))); });
  await tick(20);
  const strip = () => !!host.querySelector("[data-strip]");
  try {
    // The GIF: the picker's Gif tab, its one result.
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Emotes"]')!.click(); });
    await tick(10);
    const gifTab = [...dom.window.document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Gif");
    assert.ok(gifTab, "the Gif tab is offered");
    await act(async () => { gifTab!.click(); });
    await tick(20);
    const tile = dom.window.document.querySelector<HTMLButtonElement>("[data-gif-result]");
    assert.ok(tile, "a GIF result");
    await act(async () => { tile!.click(); });
    await tick(20);
    assert.equal(sent.length, 1, "the GIF was sent");
    assert.equal(sent[0]!["m.relates_to"], undefined, "a GIF is not sent as a reply");
    assert.ok(strip(), "picking a GIF cleared the Reply strip");

    // The file: staged, then Enter.
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File([new Uint8Array(8)], "a.png", { type: "image/png" })], configurable: true });
    await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
    await tick(10);
    const ta = host.querySelector("textarea")!;
    await act(async () => { ta.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await tick(20);
    assert.equal(sent.length, 2, "the file was sent");
    assert.deepEqual(sent[1]!["m.relates_to"], { "m.in_reply_to": { event_id: ASKED.eventId } }, "the file answers the message");
    assert.ok(!strip(), "the strip stayed up after the files went");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
