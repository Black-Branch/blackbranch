// "Can't change yet" clears by itself (task 101, third review item 3): while any row shows it
// (stream-api's first minute, stream-ingest not reported), the Admin Panel re-reads its view on one
// timer; the state goes, the control comes back without a reload, and the timer stops.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/instance/adminPanelNotYet.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = dom.window.MutationObserver;
const { default: AdminPanel, NOT_YET_POLL_MS } = await import("./AdminPanel.tsx");
const { createRoot } = await import("react-dom/client");

const key = (over: Record<string, unknown>) => ({
  key: "streamer.displayName", label: "Streamer display name", description: "", tier: "instance", kind: "string", secret: false, reload: "live", module: "core",
  defaultValue: null, testable: false, envNames: [], hostApplied: false, stored: null, tests: [], disagree: false, notYet: false,
  packages: [{ package: "web", known: true, source: "database", envName: null, display: "Casey", error: null, envOverrides: false }], ...over,
});
let notYet = true;
let reads = 0;
/** When set, the next instance reads wait here until the test answers them (in order). */
let hold: { answer: (nY: boolean) => void }[] | null = null;
const view = (nY: boolean) => ({ processes: [], botName: null, botSpeakOn: null, canRestart: false, bundle: true, render: null, guides: [], ownerPlugin: true, keys: [key({ notYet: nY })] });
globalThis.fetch = (async (url: string) => {
  const u = String(url);
  if (u.startsWith("/api/admin/instance")) reads++;
  if (u.startsWith("/api/admin/instance") && hold) {
    const q = hold;
    return new Promise<Response>((resolve) => { q.push({ answer: (nY) => resolve(new Response(JSON.stringify(view(nY)), { status: 200, headers: { "Content-Type": "application/json" } })) }); });
  }
  const body = u.startsWith("/api/me") ? { matrixId: "@casey:site.test" }
    : u.startsWith("/api/admin/instance") ? { processes: [], botName: null, botSpeakOn: null, canRestart: false, bundle: true, render: null, guides: [], ownerPlugin: true, keys: [key({ notYet })] }
    : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

// A clock the test drives: the panel's interval timers, recorded instead of run.
const timers = new Map<number, { fn: () => void; ms: number }>();
let next = 1;
const g = globalThis as unknown as { setInterval: unknown; clearInterval: unknown };
const realSet = g.setInterval, realClear = g.clearInterval;
g.setInterval = (fn: () => void, ms: number) => { const id = next++; timers.set(id, { fn, ms }); return id; };
g.clearInterval = (id: number) => { timers.delete(id); };
const pollers = () => [...timers.values()].filter((t) => t.ms === NOT_YET_POLL_MS);

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

test("Can't change yet: one timer re-reads the view; when the state goes, the control is back and the timer stops", async () => {
  resetStorage();
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  try {
    await act(async () => { root.render(React.createElement(AdminPanel as never, { at: "site-settings" })); });
    await settle();
    const row = () => el.querySelector('[data-key="streamer.displayName"]');
    assert.ok(row(), "premise: the row is on the open place");
    assert.equal(row()!.querySelector("[data-not-yet]")?.textContent, "Can't change yet");
    assert.ok(row()!.querySelector("input") === null, "no control while it cannot be changed");
    assert.equal(pollers().length, 1, "one timer while a row needs it");
    assert.ok(NOT_YET_POLL_MS >= 2_000 && NOT_YET_POLL_MS <= 10_000, "every few seconds");
    // The minute passes (or stream-ingest reports): the next tick reads the view again.
    notYet = false;
    const before = reads;
    await act(async () => { pollers()[0]!.fn(); });
    await settle();
    assert.equal(reads, before + 1, "the tick read the view");
    assert.ok(row()!.querySelector("[data-not-yet]") === null, "the state is gone");
    assert.ok(row()!.querySelector("input"), "the control is back, no reload");
    assert.equal(pollers().length, 0, "the timer stopped");
  } finally {
    await act(async () => { root.unmount(); });
    el.remove();
  }
});

// Fourth review, nit: the re-read starts none while one is in flight, ignores a slower earlier
// answer, and pauses while the tab is hidden.
test("the re-read: none while one is in flight, paused while the tab is hidden (the newest answer wins: latestRead.test.ts)", async () => {
  resetStorage();
  notYet = true; hold = null;
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  let visibility = "visible";
  Object.defineProperty(dom.window.document, "visibilityState", { configurable: true, get: () => visibility });
  try {
    await act(async () => { root.render(React.createElement(AdminPanel as never, { at: "site-settings" })); });
    await settle();
    assert.equal(pollers().length, 1, "premise: the timer runs");
    hold = [];
    const before = reads;
    await act(async () => { pollers()[0]!.fn(); });
    await act(async () => { pollers()[0]!.fn(); });
    assert.equal(reads, before + 1, "a second tick while the first read is in flight starts none");
    // Hidden: a tick reads nothing.
    hold[0]!.answer(true);
    await settle();
    visibility = "hidden";
    const hiddenBefore = reads;
    await act(async () => { pollers()[0]!.fn(); });
    assert.equal(reads, hiddenBefore, "paused while the tab is hidden");
    visibility = "visible";
    assert.equal(reads, hiddenBefore, "visible again, nothing read until the next tick");
  } finally {
    hold = null;
    await act(async () => { root.unmount(); });
    el.remove();
    g.setInterval = realSet; g.clearInterval = realClear;
  }
});
