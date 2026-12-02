// Admin Panel → Site → Support tickets, mounted: the "Forward to Black Branch" switch, a Send per
// ticket and Send all (skipping what was sent). This release has no transport (ticketForward.ts),
// so the page shows them switched off with one line saying so; with one, they send.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/moderation/sections/supportSection.render.test.ts
import "../../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";
const { default: SupportSection } = await import("./SupportSection.tsx");
const { forwarding, forwardTickets } = await import("../../../lib/ticketForward.ts");
const { createRoot } = await import("react-dom/client");

const tickets = [
  { id: 1, kind: "bug", body: "The player froze.", transcript: null, created_at: new Date().toISOString(), who: "casey" },
  { id: 2, kind: "other", body: "How do I link Kick?", transcript: null, created_at: new Date().toISOString(), who: "robin" },
];
let fwd: unknown = { available: false, on: false, sent: [] };
// The real routes send a ticket's id as TEXT (a bigint column): a case below switches this on.
let idsAsText = false;
const asSent = <T extends { id: number }>(t: T) => (idsAsText ? { ...t, id: String(t.id) } : t);
let sent: { url: string; body: unknown }[] = [];
let asked: string[] = [];
let notes: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const u = String(url);
  if (init?.method === "POST") sent.push({ url: u, body: JSON.parse(String(init.body)) });
  asked.push(u);
  const one = /[?&]ticket=(\d+)/.exec(u)?.[1];
  const body = one ? { ticket: one === "57" ? { ...tickets[0], id: 57, body: "An old one.", status: "resolved", resolved_at: new Date().toISOString() } : null }
    : u === "/api/mod/support?status=resolved" ? { tickets: [{ ...tickets[1], id: 40, status: "resolved", resolved_at: new Date().toISOString() }], reports: [] }
    : u === "/api/mod/support" && init?.method !== "POST" ? { tickets: tickets.map(asSent), reports: [] }
    : u === "/api/admin/support/forward" && init?.method !== "POST" ? fwd : { ok: true, sent: [2], skipped: [1] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(SupportSection as never, { note: (m: string) => notes.push(m) })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("this release: the seam cannot send, and says so", async () => {
  assert.deepEqual(forwarding(), { available: false, on: false, sent: [] });
  assert.deepEqual(await forwardTickets([1]), { ok: false, error: "Forwarding tickets to Black Branch arrives in a later release." });
});

test("without a transport: the switch, Send and Send all are there, switched off, with a state label saying why", async () => {
  fwd = { available: false, on: false, sent: [] };
  const { el, done } = await mount();
  const card = el.querySelector('[aria-label="Forward to Black Branch"]')!;
  assert.equal(card.getAttribute("data-forwarding"), "later");
  assert.equal((card.querySelector("[role=switch]") as HTMLButtonElement).disabled, true);
  assert.equal((card.querySelector("[data-send-all]") as HTMLButtonElement).disabled, true);
  assert.match(card.querySelector("[data-state-label]")?.textContent ?? "", /^In a later release$/);
  assert.doesNotMatch(card.textContent ?? "", /arrives in a later release|Sends a ticket to the project/);
  assert.equal(el.querySelectorAll("[data-send]").length, 2, "a Send per ticket");
  for (const b of el.querySelectorAll("[data-send]")) assert.equal((b as HTMLButtonElement).disabled, true);
  await done();
});

test("with a transport: a sent ticket says Sent; Send sends one; Send all asks for every open one", async () => {
  fwd = { available: true, on: true, sent: [1] };
  const { el, done } = await mount();
  const one = el.querySelector('[data-send="1"]') as HTMLButtonElement;
  assert.equal(one.textContent, "Sent");
  assert.equal(one.disabled, true);
  sent = [];
  await act(async () => { (el.querySelector('[data-send="2"]') as HTMLButtonElement).click(); });
  await act(async () => { (el.querySelector("[data-send-all]") as HTMLButtonElement).click(); });
  assert.deepEqual(sent, [{ url: "/api/admin/support/forward", body: { ids: [2] } }, { url: "/api/admin/support/forward", body: { all: true } }]);
  await done();
});

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function type(el: Element, text: string) {
  const box = el.querySelector("[data-ticket-find]") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await tick();
}
const shown = (el: Element) => [...el.querySelectorAll("[data-ticket]")].map((x) => x.getAttribute("data-ticket"));

test("item 2: every ticket shows its number, selectable; the notes name it", async () => {
  fwd = { available: true, on: true, sent: [] };
  notes = [];
  const { el, done } = await mount();
  const nos = [...el.querySelectorAll("[data-ticket-no]")];
  assert.deepEqual(nos.map((x) => x.textContent), ["#1", "#2"]);
  for (const x of nos) assert.match(x.className, /select-all/, "one click selects the whole number to copy");
  await act(async () => { (el.querySelector('[data-resolve="1"]') as HTMLButtonElement).click(); });
  await tick();
  assert.ok(notes.includes("Resolved #1."), notes.join(" | "));
  await act(async () => { (el.querySelector('[data-send="2"]') as HTMLButtonElement).click(); });
  await tick();
  assert.ok(notes.some((n) => n.startsWith("Sent #2 to Black Branch")), notes.join(" | "));
  await done();
});

test("item 2: the list is searched by number or words; a number not in the list is asked for, open or resolved", async () => {
  fwd = { available: false, on: false, sent: [] };
  const { el, done } = await mount();
  await type(el, "#2");
  assert.deepEqual(shown(el), ["2"]);
  await type(el, "froze");
  assert.deepEqual(shown(el), ["1"]);
  asked = [];
  await type(el, "57");
  assert.ok(asked.includes("/api/mod/support?ticket=57"), asked.join(" | "));
  assert.deepEqual(shown(el), ["57"]);
  assert.match(el.querySelector('[data-ticket="57"]')!.textContent!, /Resolved/);
  await type(el, "#58");
  assert.match(el.querySelector("[data-ticket-none]")!.textContent!, /No ticket #58/);
  await type(el, "");
  assert.deepEqual(shown(el), ["1", "2"]);
  await done();
});

test("ids sent as text (a bigint column): a typed number finds the listed ticket at once, and a sent one still says Sent", async () => {
  idsAsText = true;
  fwd = { available: true, on: true, sent: ["2"] };
  try {
    const { el, done } = await mount();
    asked = [];
    await type(el, "#2");
    assert.deepEqual(shown(el), ["2"], "the listed ticket is found without waiting for a lookup");
    assert.ok(!asked.some((u) => u.includes("ticket=2")), `no extra lookup for a ticket already in the list: ${asked.join(" | ")}`);
    assert.equal(el.querySelector("[data-ticket-none]"), null);
    assert.match(el.querySelector('[data-send="2"]')!.textContent!, /^Sent$/);
    await done();
  } finally {
    idsAsText = false;
    fwd = { available: false, on: false, sent: [] };
  }
});

test("item 2: Resolved lists the closed ones, numbered, with no Resolve button", async () => {
  fwd = { available: false, on: false, sent: [] };
  const { el, done } = await mount();
  asked = [];
  await act(async () => { (el.querySelector('[data-view="resolved"]') as HTMLButtonElement).click(); });
  await tick();
  assert.ok(asked.includes("/api/mod/support?status=resolved"));
  assert.deepEqual(shown(el), ["40"]);
  assert.equal(el.querySelector('[data-ticket="40"] [data-ticket-no]')!.textContent, "#40");
  assert.equal(el.querySelector('[data-resolve="40"]'), null);
  await done();
});
