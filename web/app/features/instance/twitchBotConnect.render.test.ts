// Admin Panel → Platforms → Twitch, the "Bot account" row, mounted in each of its states.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/twitchBotConnect.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { TwitchBotConnect } = await import("./TwitchBotConnect.tsx");
const { createRoot } = await import("react-dom/client");

let view: unknown = null;
const asked: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  asked.push(`${method} ${new URL(String(url), "http://x").pathname}`);
  if (method === "POST") return Response.json({ error: "unavailable" }, { status: 503 });
  if (method === "DELETE") { view = { app: true, state: "none", name: null }; return Response.json({ ok: true }); }
  return Response.json(view);
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount(v: unknown, search = "?at=twitch") {
  view = v;
  dom.window.history.replaceState(null, "", `/admin${search}`);
  const notes: string[] = [];
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(TwitchBotConnect, { note: (m: string) => { notes.push(m); }, reload: null })); });
  await settle();
  const buttons = () => [...el.querySelectorAll("button")].map((b) => b.textContent);
  const press = async (name: string) => { await act(async () => { [...el.querySelectorAll("button")].find((b) => b.textContent === name)!.click(); }); await settle(); };
  return { el, notes, buttons, press, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("no Twitch app saved: nothing without an account; an account that is held can still be disconnected, not reconnected", async () => {
  const m = await mount({ app: false, state: "none", name: null });
  assert.equal(m.el.textContent, "");
  await m.done();
  for (const state of ["connected", "refused"]) {
    const held = await mount({ app: false, state, name: "caseybot" });
    assert.match(held.el.textContent!, /caseybot/, state);
    assert.deepEqual(held.buttons(), ["Disconnect"], state);
    await held.done();
  }
});

test("not connected: Connect; connected: the name and Disconnect; refused: Reconnect Twitch", async () => {
  const none = await mount({ app: true, state: "none", name: null });
  assert.match(none.el.textContent!, /Bot account/);
  assert.deepEqual(none.buttons(), ["Connect"]);
  await none.press("Connect");
  assert.equal(asked.at(-1), "POST /api/admin/twitch-bot");
  assert.equal(none.notes.length, 1, "a start that failed is said");
  await none.done();

  const on = await mount({ app: true, state: "connected", name: "caseybot" });
  assert.match(on.el.textContent!, /caseybot/);
  assert.deepEqual(on.buttons(), ["Disconnect"]);
  await on.press("Disconnect");
  assert.ok(asked.includes("DELETE /api/admin/twitch-bot"));
  assert.deepEqual(on.buttons(), ["Connect"]);
  await on.done();

  const refused = await mount({ app: true, state: "refused", name: "caseybot" });
  assert.match(refused.el.textContent!, /caseybot.*Disconnected/);
  assert.deepEqual(refused.buttons(), ["Reconnect Twitch", "Disconnect"]);
  await refused.done();
});

test("a return that failed says so once, and an unknown word says nothing", async () => {
  const m = await mount({ app: true, state: "none", name: null }, "?at=twitch&bot=channel");
  assert.match(m.el.textContent!, /the channel's account/);
  assert.equal(dom.window.location.search, "?at=twitch", "the word leaves the address");
  await m.done();
  const odd = await mount({ app: true, state: "none", name: null }, "?at=twitch&bot=%3Cb%3Ehello");
  assert.doesNotMatch(odd.el.textContent!, /hello/);
  await odd.done();
});
