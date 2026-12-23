// Bans, as a mod meets them (owner's decision): the panel form starts on a 10-minute timeout with
// a reason field and a button that names the action; only a permanent ban asks to be confirmed.
// The user card's timeout and ban act at once, and so does the message's removal; the Undo lifts
// the ban only. Its permanent ban asks first.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/banActions.render.test.ts

import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import { installResizeObserverStub } from "./testTsx.ts";

installResizeObserverStub();
// The card's name fitting reads computed styles, a window global jsdom keeps on its window.
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
// next/link's prefetch observer schedules through `self`.
(globalThis as unknown as { self: unknown }).self = globalThis;
const { default: BanSection } = await import("@/app/features/moderation/sections/BanSection");
const { default: UserCard } = await import("@/app/components/UserCard");
const { pendingUndos, flushUndos } = await import("./modUndo.ts");
const { default: HistorySection } = await import("@/app/features/moderation/sections/HistorySection");
const { default: ModUndoToast } = await import("@/app/components/ModUndoToast");
const { trackPropagation } = await import("./modPropagation.ts");
const { createRoot } = await import("react-dom/client");

type Call = { url: string; method: string; body: Record<string, unknown> | undefined };

function serve(routes: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    return Promise.resolve(new Response(JSON.stringify(key ? routes[key] : {}), { status: 200, headers: { "content-type": "application/json" } }));
  };
  return calls;
}

const posts = (calls: Call[], url: string) => calls.filter((c) => c.url === url && c.method !== "GET");

function button(re: RegExp): HTMLButtonElement | null {
  return ([...dom.window.document.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? "")) ?? null;
}

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new dom.window.Event(el instanceof dom.window.HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

async function mount(el: React.ReactElement) {
  resetStorage();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return { host, cleanup: () => act(async () => { root.unmount(); host.remove(); }) };
}

// ─── The Bans form ───────────────────────────────────────────────────────────

test("the form starts on a 10-minute timeout, names it on the button, and sends the reason", async () => {
  const calls = serve({ "/api/mod/bans": { bans: [] }, "/api/mod/ban": { ok: true, applied: true } });
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {}, initialTarget: "@casey:site.test" }));
  const select = host.querySelector("select") as HTMLSelectElement;
  assert.equal(select.value, "10", "the form defaulted to something other than a 10-minute timeout");
  assert.ok(button(/^Time out 10m$/), "the button does not say what it will do");
  await act(async () => { setValue(host.querySelector('input[aria-label="Reason"]') as HTMLInputElement, "spam links"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  const [sent] = posts(calls, "/api/mod/ban");
  // What was typed goes to the server as a name: the server finds the person (modTargetName.ts).
  assert.deepEqual(sent?.body, { name: "@casey:site.test", override: false, purge: true, durationMinutes: 10, reason: "spam links" });
  await cleanup();
});

test("the form sends a name with capitals as typed; a refusal shows the server's own words, in the form, until the next press", async () => {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url) === "/api/mod/ban") return Promise.resolve(new Response("Forbidden — only an admin can moderate a moderator", { status: 403 }));
    return Promise.resolve(Response.json({ bans: [] }));
  };
  const notes: string[] = [];
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: (m: string) => notes.push(m) }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "Casey"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(posts(calls, "/api/mod/ban")[0]?.body?.name, "Casey");
  const said = host.querySelector("[data-ban-result]");
  assert.equal(said?.textContent?.includes("Forbidden — only an admin can moderate a moderator"), true, `the form said: ${said?.textContent}`);
  assert.equal(host.textContent?.includes("Ban failed."), false, "a bare 'Ban failed.' in place of the reason");
  await cleanup();
});

test("several people by one name: the form names the choices, and picking one sends its id", async () => {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), method: init?.method ?? "GET", body });
    if (String(url) === "/api/mod/ban" && body?.name === "echo") {
      return Promise.resolve(Response.json({ error: "More than one person is named “echo”.", choices: [
        { id: "@echo:site.test", label: "Echo, site account" }, { id: "0123456789ab", label: "echo on Twitch" }] }, { status: 409 }));
    }
    if (String(url) === "/api/mod/ban") return Promise.resolve(Response.json({ ok: true, applied: true, batchId: "b1", platforms: [] }));
    return Promise.resolve(Response.json({ bans: [] }));
  };
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "echo"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const pick = button(/echo on Twitch/);
  assert.ok(pick, "the choices were not offered");
  await act(async () => { pick!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 2);
  // The choice goes back as an id, matched exactly: never searched again by name.
  assert.equal(sent[1]!.body?.canonicalId, "0123456789ab");
  assert.equal(sent[1]!.body?.name, undefined);
  const said = host.querySelector("[data-ban-result]")?.textContent ?? "";
  assert.match(said, /^Timed out 10 minutes · echo on Twitch/, "the result names the one chosen");
  await cleanup();
});

// A form that answers "several" for the typed name and acts for any id: what each press sent.
function serveNamesakes(url: string, typed: string, choices: { id: string; label: string }[]) {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (u: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(u), method: init?.method ?? "GET", body });
    if (String(u) === url && body?.name === typed) {
      return Promise.resolve(Response.json({ error: `More than one person is named “${typed}”.`, choices }, { status: 409 }));
    }
    if (String(u) === url) return Promise.resolve(Response.json({ ok: true, applied: true, batchId: "b9", platforms: [], purged: 2 }));
    return Promise.resolve(Response.json({ bans: [] }));
  };
  return calls;
}
const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); });
const TWO = [{ id: "0123456789ab", label: "Wren · YouTube · id …6789ab · last line 2 min ago" },
  { id: "@wren:site.test", label: "Wren · site account · @wren · last line 9 days ago" }];

test("fix 2, the blocker: a permanent ban picked from the namesake list goes out, for that person, on the pick", async () => {
  const calls = serveNamesakes("/api/mod/ban", "wren", TWO);
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "wren"); });
  await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, "perm"); });
  await act(async () => { button(/^Ban permanently$/)!.click(); });
  await act(async () => { button(/^Confirm permanent ban\?$/)!.click(); });
  await settle();
  const pick = button(/id …6789ab/);
  assert.ok(pick, "the choices were not offered");
  // The permanent ban was confirmed for this name already: picking the person IS the decision.
  await act(async () => { pick!.click(); });
  await settle();
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 2, `presses sent ${sent.length} requests: ${JSON.stringify(sent.map((s) => s.body))}`);
  assert.equal(sent[1]!.body?.canonicalId, "0123456789ab", "the pick did not carry that person's id");
  assert.equal(sent[1]!.body?.name, undefined, "the pick was searched again by name");
  assert.equal(sent[1]!.body?.durationMinutes, undefined, "permanent means no duration");
  assert.match(host.querySelector("[data-ban-result]")?.textContent ?? "", /^Banned · Wren · YouTube · id …6789ab/);
  await cleanup();
});

test("fix 2: choices from a timeout, then Permanent: the pick waits on the confirm and the confirm sends THAT person", async () => {
  const calls = serveNamesakes("/api/mod/ban", "wren", TWO);
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "wren"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await settle();
  // The moderator changes their mind about how long, then picks: a permanent ban still asks first.
  await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, "perm"); });
  await act(async () => { button(/id …6789ab/)!.click(); });
  await settle();
  assert.equal(posts(calls, "/api/mod/ban").length, 1, "a permanent ban went out on one press");
  assert.equal(button(/id …6789ab/)?.getAttribute("aria-pressed"), "true", "the pick is not shown as picked");
  // A changed mind: the other person.
  await act(async () => { button(/@wren · last line/)!.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })); button(/@wren · last line/)!.click(); });
  assert.equal(button(/@wren · last line/)?.getAttribute("aria-pressed"), "true");
  assert.equal(button(/id …6789ab/)?.getAttribute("aria-pressed"), "false");
  await act(async () => { button(/^Confirm permanent ban\?$/)!.click(); });
  await settle();
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[1]!.body?.targetId, sent[1]!.body?.name, sent[1]!.body?.durationMinutes], ["@wren:site.test", undefined, undefined]);
  await cleanup();
});

test("fix 2: a cleared box drops the choices and the pick; nothing goes out for the old name", async () => {
  const calls = serveNamesakes("/api/mod/ban", "wren", TWO);
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  const who = () => host.querySelector('input[aria-label="Who"]') as HTMLInputElement;
  await act(async () => { setValue(who(), "wren"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await settle();
  await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, "perm"); });
  await act(async () => { button(/id …6789ab/)!.click(); });
  await act(async () => { setValue(who(), ""); });
  // Compared by identity: a failed assert.equal on an element prints the whole document (a hang).
  assert.ok(button(/id …6789ab/) === null, "the old name's choices stayed after the box was cleared");
  assert.ok(button(/^Confirm permanent ban\?$/) === null, "the pick's confirm stayed armed with the box cleared");
  assert.equal(button(/^Ban permanently$/)?.disabled, true);
  assert.equal(posts(calls, "/api/mod/ban").length, 1);
  await cleanup();
});

test("fix 2: a timeout picked from the choices, every duration: one press, that person, that duration", async () => {
  for (const minutes of ["10", "60", "1440", "10080"]) {
    const calls = serveNamesakes("/api/mod/ban", "wren", TWO);
    const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
    await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "wren"); });
    await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, minutes); });
    await act(async () => { ([...host.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => /^Time out/.test(b.textContent ?? ""))!.click(); });
    await settle();
    await act(async () => { button(/@wren · last line/)!.click(); });
    await settle();
    const sent = posts(calls, "/api/mod/ban");
    assert.equal(sent.length, 2, `${minutes}: ${sent.length} requests`);
    assert.deepEqual([sent[1]!.body?.targetId, sent[1]!.body?.durationMinutes], ["@wren:site.test", Number(minutes)]);
    await cleanup();
  }
});

test("fix 2: the Purge form: a pick purges that person at once; a cleared box drops the choices", async () => {
  const { default: PurgeSection } = await import("@/app/features/moderation/sections/PurgeSection");
  const calls = serveNamesakes("/api/mod/purge", "wren", TWO);
  const { host, cleanup } = await mount(React.createElement(PurgeSection, {}));
  const who = () => host.querySelector('input[aria-label="Whose messages"]') as HTMLInputElement;
  await act(async () => { setValue(who(), "wren"); });
  await act(async () => { button(/^Purge$/)!.click(); });
  await act(async () => { button(/Confirm purge/)!.click(); });
  await settle();
  assert.ok(button(/id …6789ab/));
  await act(async () => { setValue(who(), ""); });
  assert.ok(button(/id …6789ab/) === null, "the old name's choices stayed after the box was cleared");
  await act(async () => { setValue(who(), "wren"); });
  await act(async () => { button(/^Purge$/)!.click(); });
  await act(async () => { button(/Confirm purge/)!.click(); });
  await settle();
  await act(async () => { button(/@wren · last line/)!.click(); });
  await settle();
  const sent = posts(calls, "/api/mod/purge");
  assert.equal(sent.length, 3);
  assert.deepEqual([sent[2]!.body?.targetId, sent[2]!.body?.name], ["@wren:site.test", undefined]);
  await cleanup();
});

test("a ban by a typed name says WHO the server found, not what was typed", async () => {
  const who = "Robin · site account · @robin2 · last line 3 min ago";
  serve({ "/api/mod/bans": { bans: [] }, "/api/mod/ban": { ok: true, applied: true, target: "@robin2:site.test", who, batchId: "b2", platforms: [] } });
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "robin"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.match(host.querySelector("[data-ban-result]")?.textContent ?? "", new RegExp(`^Timed out 10 minutes · ${who.replace(/[.]/g, "\\.")}`));
  await cleanup();
});

test("a permanent ban with community history reaches EVERY account of a person found by a shared identity", async () => {
  const calls = serve({ "/api/mod/bans": { bans: [] },
    "/api/mod/ban": { ok: true, applied: true, target: "0123456789ab", accountIds: ["@alt:site.test", "@casey:site.test"], batchId: "b3", platforms: [] } });
  // The community check refuses at once, so the run ends without a Matrix client; what it was ASKED is the point.
  const fetchOk = globalThis.fetch;
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) =>
    String(url).startsWith("/api/mod/ban-history") ? (calls.push({ url: String(url), method: "GET", body: undefined }), Promise.resolve(new Response("Forbidden", { status: 403 }))) : fetchOk(url, init);
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "kestrel"); });
  await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, "perm"); });
  await act(async () => { setValue(host.querySelector('select[aria-label="Delete message history"]') as HTMLSelectElement, "1h"); });
  await act(async () => { button(/^Ban permanently$/)!.click(); });
  await act(async () => { button(/Confirm permanent ban/)!.click(); });
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const asked = calls.filter((c) => c.url.startsWith("/api/mod/ban-history")).map((c) => decodeURIComponent(c.url.split("targetId=")[1] ?? ""));
  assert.deepEqual(asked, ["@alt:site.test", "@casey:site.test"], "the community history of each account (a canonical id matches nobody there)");
  await cleanup();
});

// ─── The Purge form ──────────────────────────────────────────────────────────

test("the Purge form says WHO the server found, and a choice goes back as its id", async () => {
  const { default: PurgeSection } = await import("@/app/features/moderation/sections/PurgeSection");
  const calls: Call[] = [];
  const who = "Bob · YouTube · id …a1b2c3 · last line 2 min ago";
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), method: init?.method ?? "GET", body });
    if (body?.name === "bob") return Promise.resolve(Response.json({ error: "More than one person is named “bob”.", choices: [
      { id: "0123456789ab", label: who }, { id: "@bob:site.test", label: "Bob · site account · @bob · no chat lines" }] }, { status: 409 }));
    return Promise.resolve(Response.json({ ok: true, target: "0123456789ab", purged: 3, batchId: "p1" }));
  };
  const { host, cleanup } = await mount(React.createElement(PurgeSection, {}));
  await act(async () => { setValue(host.querySelector('input[aria-label="Whose messages"]') as HTMLInputElement, "bob"); });
  await act(async () => { button(/^Purge$/)!.click(); });
  await act(async () => { button(/Confirm purge/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const choice = button(/YouTube · id …a1b2c3/);
  assert.ok(choice, "the choices were not offered");
  assert.ok(button(/@bob · no chat lines/), "each choice tells itself apart");
  await act(async () => { choice!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sent = posts(calls, "/api/mod/purge");
  assert.equal(sent[1]?.body?.canonicalId, "0123456789ab");
  assert.equal(sent[1]?.body?.name, undefined);
  assert.equal(host.querySelector("[data-purge-result]")?.textContent?.includes(`Removed 3 messages · ${who}`), true, host.querySelector("[data-purge-result]")?.textContent ?? "");
  await cleanup();
});

const SWITCH = "Also remove their recent messages";
const switchIn = (host: HTMLElement) =>
  ([...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]).find((i) => i.closest("label")?.textContent?.includes(SWITCH)) ?? null;

test("the form's switch removes their recent messages by default; off, the ban says so", async () => {
  const calls = serve({ "/api/mod/bans": { bans: [] }, "/api/mod/ban": { ok: true, applied: true } });
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {}, initialTarget: "@casey:site.test" }));
  const box = switchIn(host);
  assert.ok(box, "the form has no switch for their messages");
  assert.equal(box.checked, true, "the switch starts off");
  await act(async () => { box.click(); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  assert.equal(posts(calls, "/api/mod/ban")[0]?.body?.purge, false, "the request did not carry the switch");
  await cleanup();
});

test("a permanent ban from the form asks first; nothing is sent until it is confirmed", async () => {
  const calls = serve({ "/api/mod/bans": { bans: [] }, "/api/mod/ban": { ok: true, applied: true } });
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {}, initialTarget: "@casey:site.test" }));
  await act(async () => { setValue(host.querySelector("select") as HTMLSelectElement, "perm"); });
  await act(async () => { button(/^Ban permanently$/)!.click(); });
  assert.equal(posts(calls, "/api/mod/ban").length, 0, "a permanent ban went out on one press");
  assert.ok(button(/^Confirm permanent ban\?$/));
  // Leaving the button (focus moves on, the pointer moves off) does not quietly un-arm it.
  const armed = button(/^Confirm permanent ban\?$/)!;
  await act(async () => {
    armed.dispatchEvent(new dom.window.FocusEvent("blur"));
    armed.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
    armed.dispatchEvent(new dom.window.MouseEvent("mouseout", { bubbles: true }));
  });
  assert.ok(button(/^Confirm permanent ban\?$/), "the confirm was lost when focus moved off it");
  assert.ok(button(/^Cancel$/), "an armed ban has no visible way back");
  await act(async () => { button(/^Confirm permanent ban\?$/)!.click(); });
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body?.durationMinutes, undefined, "permanent means no duration");
  await cleanup();
});

test("a ban that did not land on a platform is marked ✗ on its Bans row", async () => {
  serve({ "/api/mod/bans": { bans: [{ matrixId: "@casey:site.test", targetName: "casey", bannedBy: "@mod:site.test", modName: null,
    reason: null, expiresAt: null, createdAt: new Date().toISOString(), failedPlatforms: ["kick"] }] } });
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.match(host.textContent ?? "", /✗ Kick/);
  await cleanup();
});

// ─── The user card ───────────────────────────────────────────────────────────

const MSG = { id: 42, platform: "native", username: "casey", text: "hi", matrixId: "@casey:site.test" };

async function openCardTools() {
  const calls = serve({
    "/api/mod/ban": { ok: true, applied: true, previous: null, batchId: "11111111-1111-1111-1111-111111111111", platforms: [] },
    "/api/mod/platform-actions": { actions: [] },
    "/api/mod/chat-history": { messages: [] },
  });
  const card = await mount(React.createElement(UserCard, { msg: MSG, isMod: true, onClose: () => {} } as never));
  await act(async () => { button(/Identity, history/)!.click(); });
  return { calls, ...card };
}

test("the card's ⏱ times out for 10 minutes at once, with an Undo; their recent messages go with it", async () => {
  const { calls, host, cleanup } = await openCardTools();
  const box = switchIn(host);
  assert.ok(box, "the card has no switch for their messages");
  assert.equal(box.checked, true, "the switch starts off");
  await act(async () => { button(/^Time out for 10m$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body?.durationMinutes, 10);
  assert.equal(sent[0]!.body?.purge, true, "the request did not carry the switch");
  assert.equal(pendingUndos().length, 1, "no Undo was offered");
  assert.equal(posts(calls, "/api/mod/delete").length, 0, "the clicked line was removed a second time beside the purge");
  flushUndos();
  await cleanup();
});

test("the card's switch turned off: the ban removes only the clicked message, at once", async () => {
  const { calls, host, cleanup } = await openCardTools();
  await act(async () => { switchIn(host)!.click(); });
  await act(async () => { button(/^Time out for 10m$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(posts(calls, "/api/mod/ban")[0]?.body?.purge, false);
  assert.equal(posts(calls, "/api/mod/delete").length, 1, "the clicked message stayed up");
  flushUndos();
  await cleanup();
});

test("the card's 🔨 bans permanently in one press, as quick as the timeout, with an Undo", async () => {
  const { calls, cleanup } = await openCardTools();
  const ban = button(/^Ban permanently$/)!;
  await act(async () => { ban.click(); ban.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 1, "two quick presses sent two bans (or none)");
  assert.equal(sent[0]!.body?.durationMinutes, undefined);
  assert.equal(pendingUndos().length, 1);
  flushUndos();
  await cleanup();
});

test("the card's ban with community history chosen asks first, and the arm survives the pointer leaving", async () => {
  const { calls, host, cleanup } = await openCardTools();
  await act(async () => { setValue(host.querySelector('select[aria-label="Delete message history"]') as HTMLSelectElement, "1h"); });
  await act(async () => { button(/^Ban permanently$/)!.click(); });
  assert.equal(posts(calls, "/api/mod/ban").length, 0, "an irreversible removal went out on one press");
  const armed = button(/^Confirm: ban permanently\?$/)!;
  assert.ok(armed, "the armed state is not visible");
  assert.match(armed.textContent ?? "", /Confirm/, "the armed state is shown only as a color or a tooltip");
  await act(async () => { armed.dispatchEvent(new dom.window.MouseEvent("mouseout", { bubbles: true })); armed.dispatchEvent(new dom.window.MouseEvent("mouseleave")); });
  assert.ok(button(/^Confirm: ban permanently\?$/), "moving the pointer off un-armed it");
  await act(async () => { button(/^Confirm: ban permanently\?$/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(posts(calls, "/api/mod/ban").length, 1);
  flushUndos();
  await cleanup();
});

test("a running timeout does not hide Ban: the card escalates in one press", async () => {
  const calls = serve({
    "/api/mod/ban?targetId=": { banned: true, expiresAt: new Date(Date.now() + 600_000).toISOString() },
    "/api/mod/ban": { ok: true, applied: true, previous: { expiresAt: new Date(Date.now() + 600_000).toISOString() }, batchId: "b2", platforms: [] },
    "/api/mod/platform-actions": { actions: [] },
    "/api/mod/chat-history": { messages: [] },
  });
  const { cleanup } = await mount(React.createElement(UserCard, { msg: MSG, isMod: true, onClose: () => {} } as never));
  await act(async () => { button(/Identity, history/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.ok(button(/^Remove timeout$/), "the lift is still offered");
  const ban = button(/^Ban permanently$/);
  assert.ok(ban, "Ban is hidden while a timeout runs");
  await act(async () => { ban!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.body?.durationMinutes, undefined);
  flushUndos();
  await cleanup();
});

// ─── Which platforms it reached ──────────────────────────────────────────────

test("a Mod history row whose action failed on a platform carries the ✗", async () => {
  serve({ "/api/mod/log": { entries: [{ id: 1, action: "ban", targetId: "@casey:site.test", targetName: "casey", performedBy: "@mod:site.test",
    modName: null, durationMinutes: null, expiresAt: null, reason: null, batchId: "b", failedPlatforms: ["kick", "youtube"], at: new Date().toISOString() }] } });
  const { host, cleanup } = await mount(React.createElement(HistorySection, { note: () => {} }));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.match(host.textContent ?? "", /✗ Kick, YouTube/);
  await cleanup();
});

test("after an action, ONE status line names each platform, and its Retry re-runs the failure", async () => {
  const calls = serve({
    "/api/mod/platform-actions/retry": { ok: true },
    "/api/mod/platform-actions": { actions: [
      { id: 1, platform: "twitch", action: "ban", ok: true, status: null, detail: null },
      { id: 2, platform: "kick", action: "ban", ok: false, status: null, detail: "no_capable_token" },
    ] },
  });
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { trackPropagation("Banned", { batchId: "b", platforms: ["twitch", "kick"] }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const line = [...dom.window.document.querySelectorAll("[data-propagation]")].find((e) => /Twitch/.test(e.textContent ?? ""));
  assert.equal(line?.querySelector("[data-propagation-text]")?.textContent, "Banned · Twitch: done · Kick: could not (missing scope)");
  assert.ok(line?.querySelector('button[aria-label="Dismiss"]'), "the result cannot be dismissed");
  assert.equal(line?.textContent?.includes("Messages:"), false, "a ban with no purge spoke about messages");
  await act(async () => { ([...line!.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === "Retry")!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(posts(calls, "/api/mod/platform-actions/retry").map((c) => c.body), [{ id: 2 }]);
  await cleanup();
});

test("after a ban with its purge, the status line says what each place removed, YouTube plainly", async () => {
  serve({
    "/api/mod/platform-actions": { actions: [
      { id: 11, platform: "twitch", action: "ban", ok: true, status: null, detail: null },
      { id: 12, platform: "youtube", action: "ban", ok: true, status: 200, detail: null },
      { id: 13, platform: "kick", action: "ban", ok: false, status: null, detail: "target_no_kick_id" },
      { id: 14, platform: "kick", action: "purge", ok: true, status: null, detail: "no_messages" },
      { id: 15, platform: "youtube", action: "purge", ok: true, status: null, detail: "no_api_message_ids (4 innertube-only)" },
    ] },
  });
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { trackPropagation("Banned", { batchId: "c", platforms: ["twitch", "kick", "youtube"], purged: 5 }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const line = [...dom.window.document.querySelectorAll("[data-propagation]")].find((e) => /Messages:/.test(e.textContent ?? ""));
  // Two lines in the DOM, so their text runs together with no space between them.
  assert.equal(line?.querySelector("[data-propagation-text]")?.textContent, [
    "Banned · Twitch: done · Kick: not on Kick · YouTube: done",
    "Messages: 5 removed here · Twitch clears them with the ban · YouTube can't remove their earlier messages from here",
  ].join(""));
  await cleanup();
});

test("the result box can be read over anything: an opaque fill, also in the see-through chat window", async () => {
  serve({});
  const { cleanup } = await mount(React.createElement("div", { className: "chat-window" }, React.createElement(ModUndoToast)));
  await act(async () => { trackPropagation("Banned · Bob · YouTube · id …a1b2c3 · last line 2 min ago", {}); });
  // The toast draws into the page's body (a portal), over whatever is there.
  const line = [...dom.window.document.querySelectorAll("[data-propagation]")].find((e) => /id …a1b2c3/.test(e.textContent ?? "")) ?? null;
  assert.ok(line, "the status line did not show");
  const classes = (line!.getAttribute("class") ?? "").split(/\s+/);
  assert.ok(classes.includes("bg-panel"), `the result box is see-through: ${classes.join(" ")}`);
  assert.equal(classes.some((c) => /^bg-surface-/.test(c)), false, "a translucent surface fill over the chat lines behind it");
  // It stays until dismissed, so it must never sit on the chat box: it rides on the bottom bar's
  // live height (Bar.tsx writes --chrome-bottom-live; a growing composer pushes it up), the way the
  // install prompt does. Found in the walk: on a phone it covered the chat box and the next typed
  // command could not be entered until it was closed.
  const stack = line!.parentElement!;
  assert.match(stack.getAttribute("style") ?? "", /bottom:\s*calc\(var\(--chrome-bottom-live, 0px\) \+ var\(--panel-gap, 12px\) \+ var\(--frame-width, 2px\)\)/,
    `the result box sits at a fixed place over the chat box: ${stack.getAttribute("style")} ${stack.getAttribute("class")}`);
  assert.equal((stack.getAttribute("class") ?? "").split(/\s+/).includes("bottom-4"), false);
  await cleanup();
});

test("the card says it could not check the ban, never \"not banned\", and keeps both Unban and Ban", async () => {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).startsWith("/api/mod/ban?")) return Promise.resolve(new Response("Moderation check unavailable — try again shortly", { status: 503 }));
    if (String(url).startsWith("/api/mod/platform-actions")) return Promise.resolve(Response.json({ actions: [] }));
    if (String(url).startsWith("/api/mod/chat-history")) return Promise.resolve(Response.json({ messages: [] }));
    return Promise.resolve(Response.json({ ok: true, applied: true, batchId: "b", platforms: [] }));
  };
  const card = await mount(React.createElement(UserCard, { msg: MSG, isMod: true, onClose: () => {} } as never));
  await act(async () => { button(/Identity, history/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.ok(card.host.textContent?.includes("Could not check"), `the card said: ${card.host.textContent}`);
  assert.ok(button(/^Unban$/), "the lift is not reachable when the status is unknown");
  assert.ok(button(/^Ban permanently$/), "the ban is not reachable when the status is unknown");
  assert.ok(button(/^Time out for/), "the timeout is not reachable when the status is unknown");
  await card.cleanup();
});

// ─── fix round 2: one box ────────────────────────────────────────────────────

test("fix 2: an action with an Undo shows ONE box: its result, its platforms and the Undo; it stays until dismissed", async () => {
  const { modBanAtOnce } = await import("./modQuickActions.ts");
  const calls = serve({
    "/api/mod/ban": { ok: true, applied: true, previous: null, batchId: "b-one", platforms: ["twitch"] },
    "/api/mod/platform-actions": { actions: [{ id: 1, platform: "twitch", action: "ban", ok: true, status: null, detail: null }] },
  });
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { await modBanAtOnce({ id: 7, platform: "native", username: "casey", text: "hi", matrixId: "@casey:site.test" } as never); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const stack = dom.window.document.querySelector('[role="status"][aria-live="polite"]')!;
  const boxes = [...stack.children];
  assert.equal(boxes.length, 1, `the action shows ${boxes.length} boxes: ${boxes.map((b) => b.textContent).join(" | ")}`);
  const box = boxes[0]!;
  assert.match(box.textContent ?? "", /^Banned · Twitch: done/);
  const undo = ([...box.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === "Undo");
  assert.ok(undo, "the Undo is not in the result's box");
  assert.ok(box.querySelector('button[aria-label="Dismiss"]'), "the box cannot be dismissed");
  // The Undo's time runs out; the result stays.
  flushUndos();
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(stack.isConnected && [...stack.children].length, 1, "the result went with the Undo");
  assert.equal([...stack.querySelectorAll("button")].some((b) => b.textContent === "Undo"), false);
  void calls;
  await cleanup();
});

test("fix 2: the Undo pressed in the box says what happened in that box, never a second one", async () => {
  const { modBanAtOnce } = await import("./modQuickActions.ts");
  serve({ "/api/mod/ban": { ok: true, applied: true, previous: null, batchId: "b-two", platforms: [] }, "/api/mod/platform-actions": { actions: [] } });
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { await modBanAtOnce({ id: 8, platform: "native", username: "casey", text: "hi", matrixId: "@casey:site.test" } as never, 10); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const stack = () => dom.window.document.querySelector('[role="status"][aria-live="polite"]')!;
  await act(async () => { ([...stack().querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === "Undo")!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const boxes = [...stack().children];
  assert.equal(boxes.length, 1, boxes.map((b) => b.textContent).join(" | "));
  assert.match(boxes[0]!.textContent ?? "", /^Undone/);
  await cleanup();
});

test("fix 2: several people for a typed command: their buttons in the box; a press takes the box away and acts for that one", async () => {
  const { offerChoices } = await import("./modPropagation.ts");
  serve({});
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  const picked: string[] = [];
  await act(async () => { offerChoices("More than one person is named “wren”.", [{ id: "0123456789ab", label: "Wren · YouTube · id …6789ab" }, { id: "@wren:site.test", label: "Wren · site account · @wren" }], (c) => { picked.push(c.id); }); });
  const box = dom.window.document.querySelector("[data-propagation]")!;
  assert.match(box.textContent ?? "", /More than one person is named “wren”/);
  const choice = ([...box.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === "Wren · site account · @wren");
  assert.ok(choice, "the people are not buttons");
  await act(async () => { choice!.click(); });
  assert.deepEqual(picked, ["@wren:site.test"]);
  assert.ok(dom.window.document.querySelector("[data-propagation]") === null, "the choices stayed after the press");
  await cleanup();
});

// ─── fix round 3 ─────────────────────────────────────────────────────────────

test("fix 3: the ✕ on the choices disarms a pending pick: nothing is sent for a person the screen no longer shows", async () => {
  const calls = serveNamesakes("/api/mod/ban", "wren", TWO);
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "wren"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await settle();
  await act(async () => { setValue(host.querySelector('select[aria-label="How long"]') as HTMLSelectElement, "perm"); });
  await act(async () => { button(/id …6789ab/)!.click(); });
  assert.ok(button(/^Confirm permanent ban\?$/), "the pick did not wait on the confirm");
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-ban-result] button[aria-label="Dismiss"]')!.click(); });
  assert.ok(button(/^Confirm permanent ban\?$/) === null, "the confirm stayed armed for a pick the screen no longer shows");
  // The next press asks again, for the typed name: never the dismissed pick.
  await act(async () => { button(/^Ban permanently$/)!.click(); });
  await act(async () => { button(/^Confirm permanent ban\?$/)!.click(); });
  await settle();
  const sent = posts(calls, "/api/mod/ban");
  assert.equal(sent.length, 2, JSON.stringify(sent.map((x) => x.body)));
  assert.deepEqual([sent[1]!.body?.name, sent[1]!.body?.canonicalId], ["wren", undefined], "the dismissed pick was sent");
  await cleanup();
});

test("fix 3: the form says when an action reached several site accounts, in the server's words naming each", async () => {
  const both = { id: "0123456789ab", label: "Both site accounts: Wren · @wren, Wren · @wren2", accountIds: ["@wren:site.test", "@wren2:site.test"] };
  const reached = "Both site accounts: Wren · @wren, Wren B · @wren2";
  (globalThis as unknown as { fetch: unknown }).fetch = (u: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (String(u) === "/api/mod/ban" && body?.name === "wren") return Promise.resolve(Response.json({ error: "More than one person is named “wren”.", choices: [TWO[1], both] }, { status: 409 }));
    if (String(u) === "/api/mod/ban") return Promise.resolve(Response.json({ ok: true, applied: true, batchId: "b9", platforms: [], accounts: 2, accountIds: both.accountIds, who: reached }));
    return Promise.resolve(Response.json({ bans: [] }));
  };
  const { host, cleanup } = await mount(React.createElement(BanSection, { note: () => {} }));
  await act(async () => { setValue(host.querySelector('input[aria-label="Who"]') as HTMLInputElement, "wren"); });
  await act(async () => { button(/^Time out 10m$/)!.click(); });
  await settle();
  await act(async () => { button(/^Both site accounts/)!.click(); });
  await settle();
  const said = host.querySelector("[data-ban-result]")?.textContent ?? "";
  assert.ok(said.startsWith(`Timed out 10 minutes · ${reached}.`), said);
  await cleanup();
});

test("fix 3: a ban from a chat line that reached two site accounts says so in its box", async () => {
  const { modBanAtOnce } = await import("./modQuickActions.ts");
  const reached = "Both site accounts: Casey · @casey, Alt · @alt";
  serve({ "/api/mod/ban": { ok: true, applied: true, previous: null, batchId: "b-both", platforms: [], accounts: 2, who: reached }, "/api/mod/platform-actions": { actions: [] } });
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { await modBanAtOnce({ id: 9, platform: "kick", username: "kestrel", text: "hi", canonicalId: "0123456789ab" } as never); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const box = dom.window.document.querySelector("[data-propagation]");
  assert.match(box?.textContent ?? "", new RegExp(`^Banned · ${reached.replace(/[.]/g, "\\.")}`), box?.textContent ?? "");
  flushUndos();
  await cleanup();
});

test("fix 3: a failed Undo keeps the platforms' results and their Retry on screen", async () => {
  const { modBanAtOnce } = await import("./modQuickActions.ts");
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url) === "/api/mod/ban" && init?.method === "DELETE") return Promise.resolve(new Response("Moderation check unavailable — try again shortly", { status: 503 }));
    if (String(url) === "/api/mod/ban") return Promise.resolve(Response.json({ ok: true, applied: true, previous: null, batchId: "b-undo", platforms: ["twitch", "kick"] }));
    if (String(url).startsWith("/api/mod/platform-actions")) return Promise.resolve(Response.json({ actions: [
      { id: 1, platform: "twitch", action: "ban", ok: true, status: null, detail: null },
      { id: 2, platform: "kick", action: "ban", ok: false, status: null, detail: "no_capable_token" }] }));
    return Promise.resolve(Response.json({}));
  };
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { await modBanAtOnce({ id: 10, platform: "native", username: "casey", text: "hi", matrixId: "@casey:site.test" } as never); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const box = () => dom.window.document.querySelector("[data-propagation]");
  assert.match(box()?.textContent ?? "", /Kick: could not \(missing scope\)/);
  await act(async () => { ([...box()!.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.textContent === "Undo")!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const text = box()?.textContent ?? "";
  assert.match(text, /Moderation check unavailable/, `the Undo's failure is not said: ${text}`);
  assert.match(text, /Twitch: done · Kick: could not \(missing scope\)/, `the platforms' results went with the failed Undo: ${text}`);
  assert.ok(([...box()!.querySelectorAll("button")] as HTMLButtonElement[]).some((b) => b.textContent === "Retry"), "the Retry went with the failed Undo");
  await cleanup();
});
