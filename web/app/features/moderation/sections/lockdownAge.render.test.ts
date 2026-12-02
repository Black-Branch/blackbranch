// The Lockdown screen, mounted: the account-age lever's labels come from the lockdown view's
// `checkable` (stream-api /lockdown/checkable) — "Holds <the checkable ones>" and one "Not held: …"
// label for the rest; the old "holds ALL Kick chat" and every sentence under the lever are gone
// (task 104).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/moderation/sections/lockdownAge.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";
const { default: LockdownSection } = await import("./LockdownSection.tsx");
const { createRoot } = await import("react-dom/client");

let state: Record<string, unknown> = {};
globalThis.fetch = (async () => new Response(JSON.stringify(state), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

const base = { signupsDisabled: false, crosspostDisabled: false, minAccountAgeDays: 0, ingestPaused: [], subOnly: false, expiresAt: null, live: false, reason: null, updatedBy: null, updatedAt: null, homeserver: null };

async function ageText(over: Record<string, unknown>) {
  state = { ...base, ...over };
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(LockdownSection as never, { note: () => {} })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const out = {
    held: el.querySelector("[data-age-held]")?.textContent ?? null,
    unknown: el.querySelector("[data-age-unknown]")?.textContent ?? null,
    all: el.textContent ?? "",
  };
  await act(async () => { root.unmount(); el.remove(); });
  return out;
}

test("armed, Kick uncheckable: 'Holds Twitch and YouTube' and 'Not held: Kick and Streamplace' as labels", async () => {
  const r = await ageText({ minAccountAgeDays: 7, checkable: { twitch: true, youtube: true, kick: false, streamplace: false } });
  assert.equal(r.held, "Holds Twitch and YouTube");
  assert.equal(r.unknown, "Not held: Kick and Streamplace");
  assert.doesNotMatch(r.all, /ALL Kick chat|Held messages wait in review/);
});

test("an older server with no checkable answer: no platform named, nothing claimed about Kick", async () => {
  const r = await ageText({ minAccountAgeDays: 0, checkable: null });
  assert.equal(r.held, "Where age is known");
  assert.equal(r.unknown, null);
  assert.doesNotMatch(r.all, /ALL Kick chat|Kick publishes no account age/);
});

test("no paragraph on the Lockdown card: the intro, each lever's line, the ingest line and the held-messages line are gone", async () => {
  const r = await ageText({ minAccountAgeDays: 7, signupsDisabled: true, checkable: { twitch: true } });
  for (const gone of [/Existing members can always sign in/, /Blocks creation of new accounts/, /Stops site chat being sent on/,
    /Only subscribers, mods and admins can send/, /does not come in at all/, /Held messages appear in the chat review bar/]) {
    assert.doesNotMatch(r.all, gone);
  }
});
