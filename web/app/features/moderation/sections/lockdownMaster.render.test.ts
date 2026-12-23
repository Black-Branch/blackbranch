// The Lockdown card, mounted, against a stand-in for /api/mod/lockdown that keeps what is posted:
// the title row is the master control (the state as its label — Open / Partially locked / Locked,
// derived from the levers — the expiry only when one is set, and buttons named by what pressing
// does), and each lever is a switch, on = blocked, that shows its lever and sets it.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/moderation/sections/lockdownMaster.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";
const { default: LockdownSection } = await import("./LockdownSection.tsx");
const { createRoot } = await import("react-dom/client");

const base = { signupsDisabled: false, crosspostDisabled: false, minAccountAgeDays: 0, ingestPaused: [] as string[], subOnly: false, expiresAt: null as string | null, untilStreamEnd: false, live: false, reason: null, updatedBy: null, updatedAt: null, homeserver: null, checkable: null };
let state: Record<string, unknown> = { ...base };
let posts: Record<string, unknown>[] = [];

// The route's part this card depends on: a POST sets the levers it names; an expiry in minutes
// becomes a moment, null clears it.
globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    posts.push(body);
    const { expiresInMinutes, ...levers } = body;
    state = { ...state, ...levers };
    if (expiresInMinutes === null) state = { ...state, expiresAt: null, untilStreamEnd: false };
    else if (typeof expiresInMinutes === "number") state = { ...state, expiresAt: new Date(Date.now() + expiresInMinutes * 60_000).toISOString() };
  }
  return new Response(JSON.stringify(state), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function mount(over: Record<string, unknown> = {}) {
  state = { ...base, ...over };
  posts = [];
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(LockdownSection as never, { note: () => {} })); });
  await settle();
  const buttons = () => [...el.querySelectorAll("[data-lockdown-master] button")].map((b) => b.textContent);
  const button = (name: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
  const switchFor = (label: string) => el.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement | null;
  return {
    el, buttons, button, switchFor,
    stateLabel: () => el.querySelector("[data-lockdown-state]")?.textContent ?? null,
    expiry: () => el.querySelector("[data-lockdown-expiry]")?.textContent ?? null,
    press: async (b: HTMLElement | null | undefined) => { assert.ok(b, "the control is there"); await act(async () => { b.click(); }); await settle(); },
    done: () => act(async () => { root.unmount(); el.remove(); }),
  };
}

const LEVERS: { label: string; on: Record<string, unknown>; off: Record<string, unknown> }[] = [
  { label: "Block new signups", on: { signupsDisabled: true }, off: { signupsDisabled: false } },
  { label: "Block cross-posting", on: { crosspostDisabled: true }, off: { crosspostDisabled: false } },
  { label: "Minimum account age", on: { minAccountAgeDays: 7 }, off: { minAccountAgeDays: 0 } },
  { label: "Sub only", on: { subOnly: true }, off: { subOnly: false } },
  { label: "Pause all platform chat", on: { ingestPaused: ["twitch", "youtube", "kick", "streamplace"] }, off: { ingestPaused: [] } },
  { label: "Pause Twitch chat", on: { ingestPaused: ["twitch"] }, off: { ingestPaused: [] } },
  { label: "Pause YouTube chat", on: { ingestPaused: ["youtube"] }, off: { ingestPaused: [] } },
  { label: "Pause Kick chat", on: { ingestPaused: ["kick"] }, off: { ingestPaused: [] } },
  { label: "Pause Streamplace chat", on: { ingestPaused: ["streamplace"] }, off: { ingestPaused: [] } },
];

for (const lever of LEVERS) {
  test(`"${lever.label}": the switch shows its lever, and pressing it sets the lever and back`, async () => {
    const c = await mount();
    assert.equal(c.switchFor(lever.label)?.getAttribute("aria-checked"), "false");
    await c.press(c.switchFor(lever.label));
    assert.deepEqual(posts.at(-1), lever.on);
    assert.equal(c.switchFor(lever.label)?.getAttribute("aria-checked"), "true", "on = blocked");
    await c.press(c.switchFor(lever.label));
    assert.deepEqual(posts.at(-1), lever.off);
    assert.equal(c.switchFor(lever.label)?.getAttribute("aria-checked"), "false");
    await c.done();
  });
}

test("a lever already on at load: its switch is on", async () => {
  const c = await mount({ subOnly: true, ingestPaused: ["kick"] });
  assert.equal(c.switchFor("Sub only")?.getAttribute("aria-checked"), "true");
  assert.equal(c.switchFor("Pause Kick chat")?.getAttribute("aria-checked"), "true");
  assert.equal(c.switchFor("Pause Twitch chat")?.getAttribute("aria-checked"), "false");
  assert.equal(c.switchFor("Pause all platform chat")?.getAttribute("aria-checked"), "false");
  await c.done();
});

test("the lever buttons no longer name their state: no Open / Blocked button", async () => {
  const c = await mount({ signupsDisabled: true });
  assert.equal(c.button("Open"), undefined);
  assert.equal(c.button("Blocked"), undefined);
  await c.done();
});

test("the state label: Open, Partially locked, Locked", async () => {
  for (const [over, word] of [
    [{}, "Open"],
    [{ signupsDisabled: true }, "Partially locked"],
    [{ ingestPaused: ["kick"] }, "Partially locked"],
    [{ signupsDisabled: true, crosspostDisabled: true, minAccountAgeDays: 7 }, "Locked"],
  ] as const) {
    const c = await mount(over);
    assert.equal(c.stateLabel(), word, JSON.stringify(over));
    await c.done();
  }
});

test("open: the one master button is Lock everything, and confirming it locks everything", async () => {
  const c = await mount();
  assert.deepEqual(c.buttons(), ["Lock everything"]);
  await c.press(c.button("Lock everything"));
  assert.equal(posts.length, 0, "the first press asks for a confirm");
  await c.press(c.button("Confirm — lock everything"));
  assert.deepEqual(posts.at(-1), { signupsDisabled: true, crosspostDisabled: true, minAccountAgeDays: 7 });
  assert.equal(c.stateLabel(), "Locked");
  assert.deepEqual(c.buttons(), ["Lift lockdown"]);
  await c.done();
});

test("locked: the one master button is Lift lockdown, and it opens every lever and clears the expiry", async () => {
  const c = await mount({ signupsDisabled: true, crosspostDisabled: true, minAccountAgeDays: 7, subOnly: true, ingestPaused: ["kick"], expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  assert.deepEqual(c.buttons(), ["Lift lockdown"]);
  await c.press(c.button("Lift lockdown"));
  assert.deepEqual(posts.at(-1), { signupsDisabled: false, crosspostDisabled: false, minAccountAgeDays: 0, ingestPaused: [], subOnly: false, expiresInMinutes: null, reason: null });
  assert.equal(c.stateLabel(), "Open");
  assert.equal(c.expiry(), null);
  assert.deepEqual(c.buttons(), ["Lock everything"]);
  await c.done();
});

test("partially locked: both actions, the lock first; Cancel steps back from the confirm", async () => {
  const c = await mount({ crosspostDisabled: true });
  assert.deepEqual(c.buttons(), ["Lock everything", "Lift lockdown"]);
  await c.press(c.button("Lock everything"));
  assert.deepEqual(c.buttons(), ["Confirm — lock everything", "Cancel", "Lift lockdown"]);
  await c.press(c.button("Cancel"));
  assert.deepEqual(c.buttons(), ["Lock everything", "Lift lockdown"]);
  assert.equal(posts.length, 0);
  await c.done();
});

// The "Lifts by itself" picker is filled from what the server holds: a set moment is its own
// selected option, until-the-stream-ends selects that choice, none selects "No expiry".
const picker = (el: Element) => el.querySelector('select[aria-label="Lockdown expiry"]') as HTMLSelectElement;
const pickedText = (el: Element) => { const p = picker(el); return p.options[p.selectedIndex]?.textContent ?? null; };

test("the expiry picker shows the expiry the server holds, or No expiry", async () => {
  const at = "2026-12-09T18:30:00.000Z";
  const shown = new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" });
  let c = await mount({ signupsDisabled: true, expiresAt: at });
  assert.equal(picker(c.el).value, "set");
  assert.equal(pickedText(c.el), shown, "the set moment is the selected option, not No expiry");
  await c.done();
  c = await mount({ signupsDisabled: true });
  assert.equal(pickedText(c.el), "No expiry");
  assert.equal([...picker(c.el).options].some((o) => o.value === "set"), false, "no set option without an expiry");
  await c.done();
  c = await mount({ signupsDisabled: true, untilStreamEnd: true, live: true, expiresAt: at });
  assert.equal(pickedText(c.el), "Until the stream ends");
  await c.done();
  c = await mount({ expiresAt: at });
  assert.equal(pickedText(c.el), "No expiry", "a lockdown that is off has no expiry");
  await c.done();
});

test("changing the picker still applies the choice, and the picker then shows the moment set", async () => {
  const c = await mount({ signupsDisabled: true });
  const p = picker(c.el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value")!.set!.call(p, "15");
    p.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  await settle();
  assert.deepEqual(posts.at(-1), { expiresInMinutes: 15 });
  assert.equal(picker(c.el).value, "set");
  // A lever thrown afterwards does not re-send the expiry: the moment set stays as it is.
  await c.press(c.switchFor("Sub only"));
  assert.deepEqual(posts.at(-1), { subOnly: true });
  await c.done();
});

test("the expiry shows beside the state only when one is set", async () => {
  let c = await mount({ signupsDisabled: true });
  assert.equal(c.expiry(), null, "none set");
  await c.done();
  c = await mount({ signupsDisabled: true, expiresAt: "2026-12-09T18:30:00.000Z" });
  assert.match(c.expiry() ?? "", /^Lifts \S/);
  await c.done();
  c = await mount({ signupsDisabled: true, untilStreamEnd: true, expiresAt: "2026-12-09T18:30:00.000Z" });
  assert.equal(c.expiry(), "Lifts when the stream ends");
  await c.done();
});
