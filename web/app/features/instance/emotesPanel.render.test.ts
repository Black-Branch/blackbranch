// Admin Panel → Platforms → Emotes, mounted: every set the site reads, a channel set without its
// channel id says so and links where it is set, Check and Refresh go through the mod emote route
// and show each set's count, and switching a set off / approvals are said to be a later release
// (no setting is behind them), never offered as a dead control.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/emotesPanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: EmotesPanel } = await import("./EmotesPanel.tsx");
const { default: GifSettingsCard } = await import("./GifSettingsCard.tsx");
const { buildInstanceView } = await import("../../lib/instanceAdminView.ts");
const { createRoot } = await import("react-dom/client");

let sent: unknown[] = [];
let gifSent: unknown[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  // The GIFs card (its own route) reads its settings on open and saves through POST.
  if (String(url) === "/api/admin/chat/gifs") {
    if (init?.method === "POST") gifSent.push(JSON.parse(String(init.body)));
    const saved = { gifMode: "subscribers", gifGapSeconds: 30, gifRating: "pg", ...(gifSent.at(-1) as object | undefined) };
    return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  sent.push(JSON.parse(String(init?.body ?? "{}")));
  const body ={ ok: true, wouldLoad: 120, count: 120, slices: [{ id: "7tv:global", fresh: 50, prev: 50, kept: "fresh" }, { id: "7tv:channel", fresh: 9, prev: 12, kept: "last-good" }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

/** An install view with the Twitch channel and broadcaster id set, no Kick channel. */
function inst(twitchId = true) {
  const v = buildInstanceView(null);
  const set = (key: string, display: string) => {
    const k = v.keys.find((x) => x.key === key)!;
    k.packages = k.packages.map((p) => ({ ...p, display, source: "database" }));
  };
  set("platform.twitch.channel", "casey");
  if (twitchId) set("platform.twitch.broadcasterId", "4242");
  return v;
}

async function mount(go: (id: string) => void = () => {}, view = inst()) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(EmotesPanel as never, { inst: view, note: () => {}, go })); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("every set is listed, grouped by where it comes from; Kick's without a Kick channel says so once and links Kick", async () => {
  const opened: string[] = [];
  const { el, done } = await mount((id) => opened.push(id));
  const ids = [...el.querySelectorAll("[data-set]")].map((x) => x.getAttribute("data-set"));
  assert.deepEqual(ids, ["7tv:global", "bttv:global", "ffz:global", "twitch:channel", "7tv:channel", "bttv:channel", "ffz:channel", "7tv:kick"]);
  assert.deepEqual([...el.querySelectorAll("[data-emote-group]")].map((g) => g.getAttribute("data-emote-group")), ["global", "twitch", "kick"]);
  assert.deepEqual([...el.querySelectorAll("[data-missing]")].map((x) => x.getAttribute("data-emote-group")), ["kick"], "the missing channel is the platform's, said once");
  await act(async () => { (el.querySelector('[data-emote-group="kick"] button') as HTMLButtonElement).click(); });
  assert.deepEqual(opened, ["kick"]);
  await done();
});

test("Check and Refresh ask the mod emote route and show each set's count", async () => {
  const { el, done } = await mount();
  sent = [];
  await act(async () => { (el.querySelector("[data-emotes-check]") as HTMLButtonElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.match(el.querySelector('[data-set="7tv:global"]')?.textContent ?? "", /50/);
  assert.match(el.querySelector('[data-set="7tv:channel"]')?.textContent ?? "", /9, keeping the last 12/);
  await act(async () => { (el.querySelector("[data-emotes-refresh]") as HTMLButtonElement).click(); });
  assert.deepEqual(sent, [{ action: "check" }, { action: "refresh" }]);
  await done();
});

test("a missing channel is said once per platform, and no row is a name alone: before Check each set is a value (task 103 fix 1)", async () => {
  sent = [];
  const { el, done } = await mount();
  assert.equal([...el.querySelectorAll("[data-state-label]")].filter((x) => x.textContent === "No channel").length, 1, "Kick's, once");
  assert.equal(el.querySelectorAll("[data-emote-group]").length, 3, "vacuity: the three groups");
  for (const g of el.querySelectorAll("[data-emote-group]")) {
    const control = g.querySelector("[data-row-control]");
    assert.ok(control !== null && (control.textContent ?? "").trim().length > 0, `${g.getAttribute("data-emote-group")}: the row carries values`);
  }
  assert.equal(sent.length, 0, "nothing is asked on open");
  await done();
});

test("what this release does not have is neither offered nor announced: no Approvals card, no 'later release' (task 103)", async () => {
  const { el, done } = await mount();
  assert.ok(el.querySelector('[aria-label="Approvals"]') === null, "no card about what is not built");
  assert.doesNotMatch(el.textContent ?? "", /later release|Press Check|rebuilds itself/);
  await done();
});

// Twitch's sets are looked up by two ids (the broadcaster id; the channel name for FFZ). With one held
// and not the other, the sets left out must not be marked by grey alone: the platform says so.
test("a platform with only some of its ids still says No channel and links where it is set", async () => {
  const opened: string[] = [];
  const { el, done } = await mount((id) => opened.push(id), inst(false));
  const twitch = el.querySelector('[data-emote-group="twitch"]')!;
  assert.deepEqual([...twitch.querySelectorAll("[data-set-missing]")].map((x) => x.getAttribute("data-set")), ["twitch:channel", "7tv:channel", "bttv:channel"], "vacuity: three sets lack the broadcaster id, FFZ has its channel");
  assert.equal([...twitch.querySelectorAll("[data-state-label]")].filter((x) => x.textContent === "No channel").length, 1, "said once for the platform");
  await act(async () => { (twitch.querySelector("button") as HTMLButtonElement).click(); });
  assert.deepEqual(opened, ["twitch"]);
  await done();
});

// The GIFs card sits on Site → Chat since the regroup; it is mounted on its own here.
test("the GIFs card shows the stored settings and saves only what changed", async () => {
  gifSent = [];
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(GifSettingsCard as never, { note: () => {} })); });
  const done = async () => { await act(async () => { root.unmount(); el.remove(); }); };
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const mode = el.querySelector("#gif-mode") as HTMLSelectElement;
  const gap = el.querySelector("#gif-gap") as HTMLInputElement;
  assert.ok(mode && gap, "the card's controls");
  assert.equal(mode.value, "subscribers");
  assert.equal(gap.value, "30");
  const save = el.querySelector('[data-gif-settings] button[type="submit"]') as HTMLButtonElement;
  assert.equal(save.disabled, true, "nothing to save before a change");
  await act(async () => {
    mode.value = "off";
    mode.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  await act(async () => { save.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(gifSent, [{ gifMode: "off" }]);
  assert.equal((el.querySelector("#gif-mode") as HTMLSelectElement).value, "off");
  await done();
});
