// The Lockdown screen shows that homeserver sign-up is a separate door, as a state label on the
// signups lever (task 104: a label, not a sentence): on a bundle the lever closes it too, elsewhere
// it is not covered; a value the server's environment sets carries the lock mark.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/moderation/sections/lockdownHomeserver.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";
const { default: LockdownSection } = await import("./LockdownSection.tsx");
const { createRoot } = await import("react-dom/client");

let state: Record<string, unknown> = {};
globalThis.fetch = (async () => new Response(JSON.stringify(state), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

const base = { signupsDisabled: false, crosspostDisabled: false, minAccountAgeDays: 0, ingestPaused: [], subOnly: false, expiresAt: null, live: false, reason: null, updatedBy: null, updatedAt: null };

async function lineFor(over: Record<string, unknown>) {
  state = { ...base, ...over };
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(LockdownSection as never, { note: () => {} })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const line = el.querySelector("[data-homeserver-signup]");
  const out = { managed: line?.getAttribute("data-homeserver-signup"), text: line?.textContent ?? "", locked: !!line?.querySelector("[data-locked-mark]"), all: el.textContent ?? "" };
  await act(async () => { root.unmount(); el.remove(); });
  return out;
}

test("a bundle with sign-up open: the lever's label says it closes it too", async () => {
  const r = await lineFor({ homeserver: { managed: "bundle", registration: "open", closedByLockdown: false } });
  assert.equal(r.managed, "bundle");
  assert.equal(r.text, "Closes homeserver sign-up too");
});

test("lever on: closed by this lockdown", async () => {
  const r = await lineFor({ signupsDisabled: true, homeserver: { managed: "bundle", registration: "closed", closedByLockdown: true } });
  assert.equal(r.text, "Homeserver sign-up closed too");
});

test("not a bundle: the label says homeserver sign-up is not covered", async () => {
  const r = await lineFor({ homeserver: { managed: "outside" } });
  assert.equal(r.managed, "outside");
  assert.equal(r.text, "Homeserver sign-up not covered");
  assert.doesNotMatch(r.all, /managed outside Black Branch/);
});

test("sign-up set by the server's environment: the lock mark and its value, no sentence", async () => {
  const r = await lineFor({ signupsDisabled: true, homeserver: { managed: "server", registration: "open" } });
  assert.equal(r.managed, "server");
  assert.ok(r.locked, "the lock mark");
  assert.equal(r.text, "Homeserver sign-up: open");
});

test("a render that has not landed yet: a second label says it is retrying", async () => {
  const r = await lineFor({ signupsDisabled: true, homeserver: { managed: "bundle", registration: "closed", closedByLockdown: true, applied: false } });
  assert.equal(r.text, "Homeserver sign-up closed tooRetrying on the homeserver");
});

test("lever on, sign-up open (an admin opened it during the lockdown): said as open, not as closing", async () => {
  const r = await lineFor({ signupsDisabled: true, homeserver: { managed: "bundle", registration: "open", closedByLockdown: false, applied: true } });
  assert.equal(r.text, "Homeserver sign-up: open");
});

test("closed in the Admin Panel, lever off: its value", async () => {
  const r = await lineFor({ homeserver: { managed: "bundle", registration: "closed", closedByLockdown: false } });
  assert.equal(r.text, "Homeserver sign-up: closed");
});

test("could not be read: said as a label", async () => {
  const r = await lineFor({ homeserver: null });
  assert.equal(r.text, "Homeserver sign-up: not read");
});

test("the cross-posting lever carries no sentence and never says YouTube (no posting there in this release)", async () => {
  const r = await lineFor({ homeserver: null });
  assert.match(r.all, /Cross-posting/);
  assert.doesNotMatch(r.all, /Stops site chat being sent on/);
  assert.doesNotMatch(r.all, /sending to [^.]*YouTube/);
});
