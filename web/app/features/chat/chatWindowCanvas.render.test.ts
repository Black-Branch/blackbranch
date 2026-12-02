// The /chat window's canvas. In a browser tab it is TRANSPARENT: the window may run in a browser
// with a transparency mod, which paints the background itself. Installed as the chat app
// (app/lib/chatApp.ts) it is a window of its own, which no browser can make see-through: a cleared
// canvas there showed the window's bare white behind the rows. So the installed window keeps the
// site's page colour (globals.css html/body, in this viewer's theme), as the site's app does.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/chatWindowCanvas.render.test.ts

import "../../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
const g = globalThis as unknown as Record<string, unknown>;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
g.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
g.StorageEvent ??= dom.window.StorageEvent;
dom.window.history.replaceState(null, "", "/chat");
(dom.window as unknown as { WebSocket: unknown }).WebSocket = class { close() {} addEventListener() {} removeEventListener() {} };
(globalThis as unknown as { WebSocket: unknown }).WebSocket = (dom.window as unknown as { WebSocket: unknown }).WebSocket;
(globalThis as unknown as { fetch: unknown }).fetch = () =>
  Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));

const { default: ChatWindow } = await import("./ChatWindow.tsx");
const { BadgesProvider } = await import("../../lib/BadgesContext.tsx");
const { createRoot } = await import("react-dom/client");

/** The window as the browser would run it: a tab, the installed app, or an iPhone home-screen app. */
function displayMode(mode: "tab" | "installed" | "ios") {
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
    matches: mode === "installed" && q.includes("display-mode: standalone"),
    addEventListener() {}, removeEventListener() {},
  });
  Object.defineProperty(dom.window.navigator, "standalone", { value: mode === "ios" ? true : undefined, configurable: true });
}

async function mount() {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(BadgesProvider, null, React.createElement(ChatWindow, {}))); });
  return { unmount: () => act(async () => { root.unmount(); container.remove(); }) };
}

const canvas = () => [dom.window.document.documentElement.style.backgroundColor, dom.window.document.body.style.background];

test("in a browser tab the canvas is cleared: a transparency mod shows through", async () => {
  resetStorage();
  displayMode("tab");
  const w = await mount();
  try { assert.deepEqual(canvas(), ["transparent", "transparent"]); } finally { await w.unmount(); }
  assert.deepEqual(canvas(), ["", ""], "closing the window puts the site's canvas back");
});

test("installed as the chat app (or on an iPhone home screen) the canvas keeps the site's page colour", async () => {
  for (const mode of ["installed", "ios"] as const) {
    resetStorage();
    displayMode(mode);
    const w = await mount();
    try { assert.deepEqual(canvas(), ["", ""], `${mode}: the inline clear would show the window's bare white`); } finally { await w.unmount(); }
  }
});

test("RESTART: reopening the window decides afresh — a tab after the app clears again", async () => {
  displayMode("installed");
  let w = await mount();
  assert.deepEqual(canvas(), ["", ""]);
  await w.unmount();
  displayMode("tab");
  w = await mount();
  try { assert.deepEqual(canvas(), ["transparent", "transparent"]); } finally { await w.unmount(); }
});
