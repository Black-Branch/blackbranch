// The moderator's ⋯ menu on a chat line, mounted for real (task 111: "i also tried the quick mod
// action button and it didn't work"). The sender actions are always there on a line a moderator can
// see: waiting, visibly, while the line's identity is looked up; off with the reason when the line
// names nobody; asked again when the menu opens on a line whose lookup failed. One press, one
// request; a refusal is said in the menu, where the moderator pressed, in the server's own words.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/messageContextMenu.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

(globalThis as unknown as { HTMLElement: unknown }).HTMLElement ??= dom.window.HTMLElement;
const { MessageContextMenu } = await import("./MessageContextMenu.tsx");
const { flushUndos } = await import("../lib/modUndo.ts");
const { createRoot } = await import("react-dom/client");

type Call = { url: string; method: string; body: Record<string, unknown> | undefined };
let answer: (c: Call) => Response | Promise<Response> = () => Response.json({ ok: true, applied: true, batchId: "b", platforms: [] });
const calls: Call[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const c = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
  calls.push(c);
  return answer(c);
};

const items = () => [...dom.window.document.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
const item = (re: RegExp) => items().find((b) => re.test(b.textContent ?? "")) ?? null;

async function mount(props: Record<string, unknown>) {
  resetStorage();
  calls.length = 0;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  let closed = 0;
  const render = (p: Record<string, unknown>) => root.render(React.createElement(MessageContextMenu as never, { x: 10, y: 10, onClose: () => { closed++; }, onDelete: () => {}, ...p }));
  await act(async () => { render(props); });
  return { host, closed: () => closed, rerender: (p: Record<string, unknown>) => act(async () => { render(p); }), cleanup: () => act(async () => { root.unmount(); host.remove(); }) };
}

const LINE = { id: 7, platform: "twitch" };

test("a known sender: Time out, Purge and Ban are there and act", async () => {
  const m = await mount({ msg: { ...LINE, canonicalId: "0123456789ab" }, lookup: "known" });
  for (const re of [/Time out/, /Purge last 24h/, /^🔨 Ban$/]) assert.ok(item(re), `no ${re}`);
  assert.equal(item(/^🔨 Ban$/)!.getAttribute("aria-disabled"), null);
  await m.cleanup();
});

test("while the line's identity is looked up the actions wait, visibly — they are not left out", async () => {
  const m = await mount({ msg: { ...LINE }, lookup: "looking" });
  const ban = item(/Ban/);
  assert.ok(ban, "Ban is left out while the line's identity is looked up");
  assert.equal(ban!.getAttribute("aria-disabled"), "true");
  assert.match(ban!.textContent ?? "", /Looking up/);
  assert.ok(item(/Time out/), "Time out is left out");
  await act(async () => { ban!.click(); });
  assert.equal(calls.filter((c) => c.url === "/api/mod/ban").length, 0);
  // The answer arrives: the same menu, now able to act.
  await m.rerender({ msg: { ...LINE, canonicalId: "0123456789ab" }, lookup: "known" });
  assert.equal(item(/^🔨 Ban$/)?.getAttribute("aria-disabled"), null);
  await m.cleanup();
});

test("a failed lookup is asked again when the menu opens on that line", async () => {
  let asked = 0;
  const m = await mount({ msg: { ...LINE }, lookup: "failed", onAskAgain: () => { asked++; } });
  assert.equal(asked, 1, "opening the menu did not ask again");
  assert.match(item(/Ban/)?.textContent ?? "", /Looking up/);
  await m.cleanup();
});

test("a line that names nobody shows the actions off, with the reason", async () => {
  const m = await mount({ msg: { ...LINE }, lookup: "none" });
  const ban = item(/Ban/);
  assert.ok(ban, "Ban is left out on a line that names nobody");
  assert.equal(ban!.getAttribute("aria-disabled"), "true");
  assert.match(ban!.textContent ?? "", /No account on this line/);
  await m.cleanup();
});

test("one press, one ban: a second press while the first is in flight sends nothing new", async () => {
  let release: (r: Response) => void = () => {};
  answer = () => new Promise<Response>((r) => { release = r; });
  const m = await mount({ msg: { ...LINE, canonicalId: "0123456789ab" }, lookup: "known" });
  await act(async () => { item(/^🔨 Ban$/)!.click(); });
  assert.match(item(/Ban/)?.textContent ?? "", /Banning/, "the press shows nothing while it is answered");
  await act(async () => { item(/Ban/)!.click(); item(/Time out/)?.click(); });
  assert.equal(calls.filter((c) => c.url === "/api/mod/ban").length, 1, "a second press sent a second action");
  await act(async () => { release(Response.json({ ok: true, applied: true, batchId: "b", platforms: [] })); await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(m.closed(), 1, "the menu did not close after the ban went through");
  flushUndos();
  answer = () => Response.json({ ok: true, applied: true, batchId: "b", platforms: [] });
  await m.cleanup();
});

test("a refused ban says why in the menu, in the server's words — never a silent close", async () => {
  answer = (c) => c.url === "/api/mod/ban" ? new Response("Forbidden — only an admin can moderate a moderator", { status: 403 }) : Response.json({});
  const m = await mount({ msg: { ...LINE, canonicalId: "0123456789ab" }, lookup: "known" });
  await act(async () => { item(/^🔨 Ban$/)!.click(); await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(m.closed(), 0, "the menu closed over a refusal");
  const said = dom.window.document.querySelector('[role="menu"] [role="alert"]');
  assert.equal(said?.textContent, "Forbidden — only an admin can moderate a moderator");
  answer = () => Response.json({ ok: true, applied: true, batchId: "b", platforms: [] });
  await m.cleanup();
});
