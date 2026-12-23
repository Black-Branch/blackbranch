// The chat as a viewer sees it with the admin's name color choices on the page (the <html>
// attribute the layout writes): Twitch at "Subs and members", Kick at "Nobody", stream.place at
// "Everyone". A refused name is drawn in the viewer's "Names with no color" paint; a kept one in
// its own color. Made-up chatters.
//
// Run: systemd-run --user --scope -p MemoryMax=6G node --test app/features/chat/ownNameColorPolicy.render.test.ts

import "../../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";
import { NAME_COLOR_ATTRIBUTE } from "../../lib/nameColorPolicy.ts";

installResizeObserverStub();
const g = globalThis as unknown as Record<string, unknown>;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
g.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
g.StorageEvent ??= dom.window.StorageEvent;
dom.window.history.replaceState(null, "", "/chat");
(dom.window as unknown as { WebSocket: unknown }).WebSocket = class { close() {} addEventListener() {} removeEventListener() {} };
(globalThis as unknown as { WebSocket: unknown }).WebSocket = (dom.window as unknown as { WebSocket: unknown }).WebSocket;
(globalThis as unknown as { fetch: unknown }).fetch = (url: string) =>
  Promise.resolve(new Response(JSON.stringify(String(url).startsWith("/api/me") ? { signedIn: false } : {}), { status: 200, headers: { "content-type": "application/json" } }));

const { default: ChatWindow } = await import("./ChatWindow.tsx");
const { BadgesProvider } = await import("../../lib/BadgesContext.tsx");
const { createRoot } = await import("react-dom/client");

const at = Date.now();
const msg = (id: number, platform: string, username: string, isMember: boolean) =>
  ({ id, platform, username, message: `hello ${id}`, ts: at + id, isMember, usernameColor: "#20b020", userId: `u${id}` });
const LINES = [
  msg(1, "twitch", "tw_sub", true), msg(2, "twitch", "tw_viewer", false),
  msg(3, "kick", "kick_sub", true), msg(4, "streamplace", "sp_viewer", false),
];

/** The paint a name is drawn in: its own color, or the viewer's fallback. */
function paint(container: HTMLElement, name: string): "own" | "fallback" {
  const el = [...container.querySelectorAll<HTMLElement>("[style]")].find((e) => e.textContent?.startsWith(name) && /color/.test(e.getAttribute("style") ?? ""));
  assert.ok(el, `${name} is on the page`);
  return /--chat-fallback-name/.test(el!.getAttribute("style") ?? "") ? "fallback" : "own";
}

test("each platform's choice decides whose own color shows; refused names take the viewer's fallback", async () => {
  resetStorage();
  dom.window.document.documentElement.setAttribute(NAME_COLOR_ATTRIBUTE, JSON.stringify({ twitch: "subs", kick: "nobody" }));
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(React.createElement(BadgesProvider, null, React.createElement(ChatWindow, { initialMessages: LINES as never })));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(paint(container, "tw_sub"), "own", "a Twitch subscriber keeps their color");
    assert.equal(paint(container, "tw_viewer"), "fallback", "a Twitch viewer who is not subscribed does not");
    assert.equal(paint(container, "kick_sub"), "fallback", "Kick at Nobody: not even a sub");
    assert.equal(paint(container, "sp_viewer"), "own", "stream.place at Everyone");
  } finally {
    await act(async () => { root.unmount(); container.remove(); });
    dom.window.document.documentElement.removeAttribute(NAME_COLOR_ATTRIBUTE);
  }
});
