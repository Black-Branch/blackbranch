// Admin Panel → Payments → Tiers, the Counts as table, mounted with made-up settings: a level its
// platform does not tell apart shows what it counts as instead of a choice, and what a counted level
// still waits for is said beside it — with the way to fix it for the streamer only.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/tiersPanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: TiersPanel } = await import("./TiersPanel.tsx");
const { createRoot } = await import("react-dom/client");

const TIER = { id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ["badge"], hidden: false };
let extra: Record<string, unknown> = {};
const asked: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = new URL(String(url), "http://x").pathname;
  asked.push(`${init?.method ?? "GET"} ${path}`);
  if (path === "/api/auth/link/twitch/initiate") return Response.json({ error: "no" }, { status: 500 });
  if (path === "/api/admin/patreon/tiers") return Response.json({ configured: false, tiers: [], map: {} });
  return Response.json({
    tiers: [TIER], supporterPriceId: null, holders: {}, badges: [], twitchReconnect: null, kickEventsMissing: false,
    countsAs: { value: { twitch: { levels: { tier1: { usd: 4.99, tier: "supporter" } } }, youtube: { levels: { Big: { usd: 25, tier: "supporter" }, Small: { usd: 2, tier: "supporter" } } } } },
    ...extra,
  });
}) as typeof fetch;

async function mount(over: Record<string, unknown> = {}) {
  extra = over;
  const notes: string[] = [];
  const note = (m: string) => { notes.push(m); };
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(TiersPanel, { note })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const row = (label: string) => [...el.querySelectorAll("tr")].find((r) => r.querySelector("td")?.textContent === label)!;
  return { el, notes, row, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("Prime and the dearer YouTube levels say what they count as; every other level has its choice", async () => {
  const { el, row, done } = await mount();
  assert.equal(row("Twitch · Prime").querySelector("select") === null, true);
  assert.match(row("Twitch · Prime").textContent!, /As Tier 1$/);
  assert.ok(row("Twitch · Prime").querySelector('input[aria-label="Twitch · Prime price"]'), "its price stays editable");
  assert.equal(row("YouTube · Big").querySelector("select") === null, true);
  assert.match(row("YouTube · Big").textContent!, /As Small/);
  for (const l of ["Twitch · Tier 1", "Twitch · Tier 2", "Twitch · Tier 3", "Kick · Sub", "YouTube · Small"]) assert.ok(row(l).querySelector("select"), l);
  assert.doesNotMatch(el.textContent!, /Second push|Reconnect|No webhook/);
  await done();
});

test("what a counted level waits for: the streamer gets the button, another admin the words; Kick without its webhook says so", async () => {
  const mine = await mount({ twitchReconnect: { canReconnect: true }, kickEventsMissing: true });
  const b = [...mine.row("Twitch · Tier 1").querySelectorAll("button")].find((x) => x.textContent === "Reconnect Twitch")!;
  await act(async () => { b.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(asked.at(-1), "POST /api/auth/link/twitch/initiate");
  assert.deepEqual(mine.notes, ["Couldn't reconnect Twitch."]);
  assert.match(mine.row("Kick · Sub").textContent!, /No webhook/);
  await mine.done();
  const other = await mount({ twitchReconnect: { canReconnect: false } });
  assert.match(other.row("Twitch · Tier 1").textContent!, /Reconnect Twitch/);
  assert.equal([...other.el.querySelectorAll("button")].some((x) => x.textContent === "Reconnect Twitch"), false, "another admin would link their own channel");
  await other.done();
});
