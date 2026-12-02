// The Stream info card mounted for real (ROADMAP 28): closed reads nothing; open reads once; the
// form starts from what the platforms have; "Check changes" writes nothing and shows old → new with
// a tick each; Send writes only the ticked ones; each platform's result in its own words; the
// reconnect way back; YouTube's cost line and a spent day.
// Run: node --test app/features/stream/streamInfoCard.render.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;
(globalThis as unknown as { self: unknown }).self ??= globalThis;
const { StreamInfoCard } = await import("./StreamInfoCard.tsx");
const { createRoot } = await import("react-dom/client");

const reads = [
  { key: "twitch", label: "Twitch", status: "ready", now: { platform: "twitch", title: "Old title", categoryId: "1", categoryName: "Just Chatting", tags: ["English"] } },
  { key: "youtube", label: "YouTube", status: "ready", now: { platform: "youtube", broadcast: { id: "bc1", live: false, title: "Old title", description: "Words", scheduledStartTime: "2026-11-10T02:00:00Z", scheduledEndTime: null } } },
  { key: "kick", label: "Kick", status: "reconnect", why: "Needs reconnecting to allow this: the linked Kick account hasn't allowed changing the stream's info." },
];
const view = (over: Record<string, unknown> = {}) => ({ reads, youtubeUnits: 2, at: 1, streamerSet: true, youtubeSpentUntil: null, canReconnect: true, ...over });
const plan = (key: string, label: string, over: Record<string, unknown> = {}) => ({ key, label, status: "ready", changes: [], notes: [], blocked: null, target: null, targetAt: null, units: 0, request: null, ...over });
const plans = [
  plan("twitch", "Twitch", { changes: [{ field: "title", from: "Old title", to: "New title" }], request: { platform: "twitch", body: { title: "New title" } } }),
  plan("youtube", "YouTube", { changes: [{ field: "title", from: "Old title", to: "New title" }], target: "the next scheduled stream", targetAt: "2026-11-10T02:00:00Z", targetDetail: "“Old title” · Unlisted", units: 1,
    notes: ["YouTube doesn't take a category or tags here."], request: { platform: "youtube", mode: "update", broadcastId: "bc1", snippet: {}, thumbnail: false } }),
  plan("kick", "Kick", { status: "reconnect", blocked: "Needs reconnecting to allow this: the linked Kick account hasn't allowed changing the stream's info." }),
];

type Call = { method: string; url: string; form: Record<string, unknown> | null };
let calls: Call[] = [];
function serve(opts: { view?: unknown; plans?: unknown[]; results?: unknown[]; spentUntil?: number | null } = {}) {
  calls = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    let form: Record<string, unknown> | null = null;
    if (init?.body instanceof FormData) {
      form = {};
      for (const [k, v] of init.body.entries()) form[k] = typeof v === "string" ? JSON.parse(v) : `file:${(v as File).name}`;
    }
    calls.push({ method, url: String(url), form });
    let body: unknown = {};
    if (String(url).startsWith("/api/admin/stream/info") && method === "GET") body = opts.view ?? view();
    else if (String(url) === "/api/admin/stream/info") {
      const sent = form && "send" in form;
      body = { plans: opts.plans ?? plans, results: sent ? opts.results ?? [] : null, youtubeSpentUntil: opts.spentUntil ?? null };
    } else if (String(url).startsWith("/api/auth/link/")) body = { authorizationUrl: "https://example.org/#oauth" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(StreamInfoCard)); });
  await settle();
  return { el, done: async () => { await act(async () => { root.unmount(); }); el.remove(); } };
}
const q = (el: Element, sel: string) => el.querySelector(sel) as HTMLElement | null;
async function click(el: Element | null) { assert.ok(el, "nothing to click"); await act(async () => { (el as HTMLElement).click(); }); await settle(); }
async function type(el: Element | null, value: string) {
  assert.ok(el);
  const input = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  await settle();
}

beforeEach(() => resetStorage());

test("closed, the card reads nothing — a YouTube read costs units", async () => {
  serve();
  const m = await mount();
  assert.equal(calls.length, 0);
  assert.ok(q(m.el, ".chrome-fold-summary"));
  await m.done();
});

test("open: one read; the form starts from what the platforms have; reconnect where the link cannot write", async () => {
  serve();
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ["GET /api/admin/stream/info"]);
  assert.equal((q(m.el, '[data-field="title"]') as HTMLInputElement).value, "Old title");
  assert.equal((q(m.el, '[data-field="category"]') as HTMLInputElement).value, "Just Chatting");
  assert.equal((q(m.el, '[data-field="tags"]') as HTMLInputElement).value, "English");
  assert.equal((q(m.el, '[data-field="description"]') as HTMLTextAreaElement).value, "Words");
  assert.match(q(m.el, '[data-read="youtube"]')!.textContent ?? "", /Edits the stream scheduled for/);
  assert.match(q(m.el, '[data-read="kick"]')!.textContent ?? "", /Needs reconnecting to allow this/);
  assert.match(q(m.el, "[data-read-units]")!.textContent ?? "", /^Reading: 2 YouTube units$/);
  // The way back is the existing connect flow.
  await click(q(m.el, '[data-reconnect="kick"]'));
  assert.equal(calls.at(-1)!.url, "/api/auth/link/kick/initiate");
  assert.equal(calls.at(-1)!.method, "POST");
  // Refresh asks again, past the server's cache.
  await click([...m.el.querySelectorAll("button")].find((b) => b.textContent === "Refresh")!);
  assert.equal(calls.at(-1)!.url, "/api/admin/stream/info?refresh=1");
  await m.done();
});

test("Check changes writes nothing: the diff per platform with a tick each, and the cost line", async () => {
  serve();
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  await type(q(m.el, '[data-field="title"]'), "New title");
  await click(q(m.el, "[data-check]"));
  const check = calls.at(-1)!;
  assert.equal(check.url, "/api/admin/stream/info");
  assert.ok(check.form && !("send" in check.form), "a check sends no list of platforms to write");
  assert.equal((check.form!.form as { title: string }).title, "New title");
  const tw = q(m.el, '[data-plan="twitch"]')!;
  assert.match(tw.querySelector('[data-change="title"]')!.textContent ?? "", /Title: Old title → New title/);
  assert.equal((q(m.el, '[data-tick="twitch"]') as HTMLInputElement).checked, true);
  assert.equal((q(m.el, '[data-tick="kick"]') as HTMLInputElement).disabled, true, "a platform that cannot be written has no tick");
  assert.match(q(m.el, '[data-plan="kick"]')!.textContent ?? "", /Needs reconnecting.*Reconnect Kick/);
  assert.match(q(m.el, '[data-plan="youtube"] [data-note]')!.textContent ?? "", /doesn't take a category or tags/);
  // Task 55: the stream it edits, by title and visibility, on its own line (never cut off by the tick row).
  assert.equal(q(m.el, '[data-plan="youtube"] [data-target-detail]')!.textContent, "“Old title” · Unlisted");
  assert.equal(q(m.el, '[data-plan="twitch"] [data-target-detail]'), null);
  assert.match(q(m.el, "[data-cost]")!.textContent ?? "", /^1 of YouTube's 10,000 daily units · under 1 chat copy$/);
  assert.equal(q(m.el, "[data-send]")!.textContent, "Send to Twitch, YouTube");
  await m.done();
});

test("the tick-off: Send writes only the ticked platforms, and the cost follows the ticks", async () => {
  serve({ results: [{ key: "twitch", label: "Twitch", outcome: "sent", words: "Sent." }] });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  await click(q(m.el, "[data-check]"));
  await click(q(m.el, '[data-tick="youtube"]'));
  assert.match(q(m.el, "[data-cost]")!.textContent ?? "", /^No YouTube units$/);
  assert.equal(q(m.el, "[data-send]")!.textContent, "Send to Twitch");
  await click(q(m.el, "[data-send]"));
  assert.deepEqual(calls.at(-1)!.form!.send, ["twitch"]);
  assert.equal(q(m.el, '[data-result="twitch"]')!.getAttribute("data-outcome"), "sent");
  assert.ok(q(m.el, "[data-stale]"), "after a send the card says its reads are from before it");
  await m.done();
});

test("one platform refusing: its own words, the others still sent", async () => {
  serve({ results: [
    { key: "twitch", label: "Twitch", outcome: "sent", words: "Sent." },
    { key: "youtube", label: "YouTube", outcome: "refused", words: "Invalid title" },
  ] });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  await click(q(m.el, "[data-check]"));
  await click(q(m.el, "[data-send]"));
  assert.match(q(m.el, '[data-result="twitch"]')!.textContent ?? "", /^Twitch: Sent$/);
  assert.match(q(m.el, '[data-result="youtube"]')!.textContent ?? "", /^YouTube: Refused — Invalid title$/);
  await m.done();
});

test("editing after a check drops the diff: a send always matches what was shown", async () => {
  serve();
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  await click(q(m.el, "[data-check]"));
  assert.ok(q(m.el, "[data-send]"));
  await type(q(m.el, '[data-field="title"]'), "Changed again");
  assert.equal(q(m.el, "[data-send]"), null);
  assert.ok(q(m.el, "[data-check]"));
  await m.done();
});

test("a spent YouTube day is said in the cost line", async () => {
  serve({ plans: [plans[0], plan("youtube", "YouTube", { blocked: "YouTube's daily allowance is used up (chat copies to YouTube stop too). It comes back at midnight Pacific time. Nothing goes to YouTube until then." })], spentUntil: 8_000_000_000_000 });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  await click(q(m.el, "[data-check]"));
  assert.match(q(m.el, "[data-cost]")!.textContent ?? "", /^YouTube's daily allowance is used up/);
  assert.equal((q(m.el, '[data-tick="youtube"]') as HTMLInputElement).disabled, true);
  await m.done();
});

test("the permission check: an admin who is not the streamer gets words, not a button that would link their own channel", async () => {
  serve({ view: view({ canReconnect: false }) });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  assert.equal(q(m.el, '[data-reconnect="kick"]'), null);
  assert.match(q(m.el, '[data-read="kick"]')!.textContent ?? "", /The streamer reconnects it in Linked accounts/);
  await m.done();
});

test("no streamer account set: the card says so and points at the setting", async () => {
  serve({ view: view({ streamerSet: false, reads: [] }) });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  assert.match(q(m.el, "[data-no-streamer]")!.textContent ?? "", /^No streamer account set · Set it/);
  assert.doesNotMatch(q(m.el, "[data-no-streamer]")!.textContent ?? "", /doesn't know which account/);
  assert.equal(q(m.el, "[data-field]"), null);
  await m.done();
});

test("YouTube with nothing to edit: the read line says a start time makes a new stream", async () => {
  const none = reads.map((r) => (r.key === "youtube" ? { ...r, now: { platform: "youtube", broadcast: null, newKey: { streamId: null, names: ["Vertical", "Default stream key"] } } } : r));
  serve({ view: view({ reads: none }) });
  const m = await mount();
  await click(q(m.el, ".chrome-fold-summary"));
  assert.equal(q(m.el, '[data-read="youtube"]')!.textContent?.replace(/^YouTube/, ""), "No scheduled stream to edit — a start time makes a new one.");
  await m.done();
});
