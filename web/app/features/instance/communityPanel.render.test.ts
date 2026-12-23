// Admin Panel › Site › Community, mounted: categories hold their channels in order; every channel
// row says who can see and who can post; the New channel dialog offers encryption only where it can
// be had and says what it costs; the last run says what was put back.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/instance/communityPanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: CommunityPanel } = await import("./CommunityPanel.tsx");
const { createRoot } = await import("react-dom/client");

const here = dirname(fileURLToPath(import.meta.url));

const room = (id: number, spaceId: number, name: string, orderKey: string, over: Record<string, unknown> = {}) => ({
  id, spaceId, kind: "text", name, topic: null, avatarMxc: null, orderKey, see: "everyone", post: "everyone",
  retentionDays: 30, encrypted: false, published: true, archived: false, matrixRoomId: null, discordChannelId: null, ...over,
});
const space = (id: number, kind: string, name: string, orderKey: string, parentId: number | null = null) => ({
  id, parentId, kind, name, topic: null, avatarMxc: null, orderKey, matrixRoomId: null, gateTier: kind === "gate" ? "supporter" : null,
});

const VIEW = {
  spaces: [space(1, "hub", "Community", "a0"), space(3, "category", "Stream", "a0", 1), space(2, "category", "Talk", "a1", 1), space(9, "gate", "Supporters", "a2", 1)],
  // Out of order on purpose: the panel shows each category's channels in order-key order.
  rooms: [room(13, 2, "news", "a2"), room(11, 2, "general", "a0"), room(12, 2, "lounge", "a1", { see: "supporters", post: "mods", published: false, retentionDays: null }),
    room(21, 3, "clips", "a0"), room(31, 1, "welcome", "a0")],
  roles: [
    { key: "admin", label: "Admin", level: 100, colour: null, hoist: true, orderKey: "a0", builtin: true },
    { key: "member", label: "Member", level: 0, colour: null, hoist: false, orderKey: "a5", builtin: true },
  ],
  lastApply: {
    id: 4, mode: "apply", startedAt: "2026-10-23T14:02:00Z", finishedAt: "2026-10-23T14:02:05Z", ok: true, error: null, drift: [],
    applied: [{ op: "rename", roomId: "!g:example.tv", label: "#general", from: "general", to: "lobby", putBack: true, said: "rename #general to #lobby" },
      { op: "createRoom", roomId: "!n:example.tv", label: "#news", said: "create #news" }],
  },
  lastReport: null, latestStartedAt: "2026-10-23T14:02:00Z", reconciler: true, canAsk: true, host: null, hostReport: null, retentionCapDays: 365,
  tiers: [{ id: "supporter", name: "Supporter", rooms: true }],
};

let sent: { url: string; method: string; body: unknown }[] = [];
/** What the next answers hold: changes to the view, and when a save asked the host. */
const served: { view: Record<string, unknown>; requestedAt: string | null } = { view: {}, requestedAt: null };
let notes: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  sent.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const body = String(url) === "/api/admin/community" ? { ...VIEW, ...served.view } : { ok: true, id: 99, requestedAt: served.requestedAt };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(CommunityPanel as never, { inst: null, reloadInst: () => {}, note: (m: string) => { notes.push(m); } })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

const text = (n: Element | null | undefined) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = async (n: Element) => { await act(async () => { (n as HTMLElement).click(); }); };
const choose = async (sel: HTMLSelectElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value")!.set!.call(sel, value);
    sel.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
};

test("renders categories with their rooms in orderKey order", async () => {
  const { el, done } = await mount();
  const card = el.querySelector('section[aria-label="Channels and categories"]')!;
  assert.ok(card, "the Channels card");
  assert.equal(text(card.querySelector("h2")), "Channels and categories");
  const cats = [...card.querySelectorAll("[data-category]")].map((c) => c.getAttribute("data-category"));
  assert.deepEqual(cats, ["1", "3", "2"], "the community's own channels first, then the categories in order; the hidden supporters space never");
  const names = (id: string) => [...card.querySelectorAll(`[data-category="${id}"] li[data-room] [data-name]`)].map(text);
  assert.deepEqual(names("2"), ["general", "lounge", "news"]);
  assert.deepEqual(names("3"), ["clips"]);
  assert.deepEqual(names("1"), ["welcome"]);
  assert.match(text(card.querySelector('[data-category="2"]')), /^Talk/);
  await done();
});

// Re-pinned by task 88 (the row rules' rule 7, nothing said twice): what every channel shares is one
// line above the list; a row says only what differs from it.
test("a room row says only what differs from the one line every channel shares", async () => {
  const { el, done } = await mount();
  assert.equal(text(el.querySelector("[data-channel-defaults]")), "Unless a channel says otherwise: Who can see: Everyone in the community · Who can post: Everyone who can see · Keeps messages: As long as this server allows (365 days)");
  assert.ok(el.querySelector('li[data-room="11"] [data-sentence]') === null, "room 11 has the shared rules: no sentence of its own");
  assert.equal(text(el.querySelector('li[data-room="12"] [data-sentence]')), "Who can see: Supporters and above · Who can post: Mods and above");
  assert.match(text(el.querySelector('li[data-room="11"]')), /30 days/);
  // No days of its own: the server's limit applies (the reconciler writes the cap), never "Forever" while there is one.
  assert.doesNotMatch(text(el.querySelector('li[data-room="12"]')), /Keeps messages/, "room 12 keeps the shared days: not repeated");
  assert.doesNotMatch(text(el.querySelector("[data-channel-defaults]")), /Forever/);
  await done();
});

test("the New channel dialog offers the encryption switch for any audience, Everyone included, and shows the six-line cost list when it is on (ADR 0155)", async () => {
  const { el, done } = await mount();
  const open = [...el.querySelectorAll("button")].find((b) => text(b) === "New channel")!;
  await click(open);
  const dialog = el.querySelector('[role="dialog"][aria-label="New channel"]')!;
  assert.ok(dialog, "the dialog opened");
  const see = dialog.querySelector('select[aria-label="Who can see"]') as HTMLSelectElement;
  assert.equal(see.value, "everyone", "Everyone by default");
  const sw = dialog.querySelector('[role="switch"][aria-label="Encrypted"]')!;
  assert.ok(sw, "offered at Everyone too: Everyone is the community's members, not the public");
  assert.equal(sw.getAttribute("aria-checked"), "false", "off by default");
  assert.ok(dialog.querySelector("[data-costs]") === null, "no costs before it is on");
  await click(sw);
  const costs = [...dialog.querySelectorAll("[data-costs] li")].map(text);
  assert.deepEqual(costs, [
    "It cannot be switched off later.",
    "Server search cannot see it.",
    "Mods who are not members and the site's word filter cannot read it.",
    "A Discord-linked copy is plain text on Discord.",
    "Newcomers see earlier messages only if key sharing for past messages works.",
    "A lost device without backup loses history.",
  ]);
  // Narrowing the audience keeps the switch and its state.
  await choose(see, "supporters");
  assert.equal(dialog.querySelector('[role="switch"][aria-label="Encrypted"]')!.getAttribute("aria-checked"), "true", "still on");
  await choose(see, "everyone");
  assert.equal(dialog.querySelector('[role="switch"][aria-label="Encrypted"]')!.getAttribute("aria-checked"), "true", "still on at Everyone");
  const name = dialog.querySelector('input[aria-label="Channel name"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(name, "events");
    name.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  sent = [];
  await act(async () => { dialog.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const post = sent.find((s) => s.url === "/api/admin/community/rooms");
  assert.ok(post, JSON.stringify(sent));
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { spaceId: 1, kind: "text", name: "events", topic: null, see: "everyone", post: "everyone", seeTier: null, postTier: null, retentionDays: 30, encrypted: true });
  await done();
});

test("a channel's access offers each higher tier with Tier rooms; the row names it; one tier changes nothing", async () => {
  const options = (el: Element, label: string) => [...el.querySelectorAll(`[role="dialog"] select[aria-label="${label}"] option`)].map(text);
  const edit = (el: Element, id: number) => click([...el.querySelectorAll(`li[data-room="${id}"] button`)].find((b) => text(b) === "Edit")!);
  const one = await mount();
  await edit(one.el, 12);
  assert.deepEqual(options(one.el, "Who can see"), ["Everyone in the community", "Supporters and above", "Mods and above", "Staff and above", "Invited people only"]);
  await one.done();

  served.view = {
    tiers: [{ id: "supporter", name: "Supporter", rooms: true }, { id: "t_silver", name: "Silver", rooms: false }, { id: "t_gold", name: "Gold", rooms: true }],
    rooms: [room(12, 2, "lounge", "a1", { see: "supporters", seeTier: "t_gold", post: "supporters", postTier: null, published: false })],
  };
  const { el, done } = await mount();
  assert.equal(text(el.querySelector('li[data-room="12"] [data-sentence]')), "Who can see: Gold and above · Who can post: Supporters and above");
  await edit(el, 12);
  assert.deepEqual(options(el, "Who can see"), ["Everyone in the community", "Supporters and above", "Gold and above", "Mods and above", "Staff and above", "Invited people only"]);
  assert.deepEqual(options(el, "Who can post"), ["Everyone who can see", "Supporters and above", "Gold and above", "Staff and above", "Mods and above"]);
  const see = el.querySelector('select[aria-label="Who can see"]') as HTMLSelectElement;
  const post = el.querySelector('select[aria-label="Who can post"]') as HTMLSelectElement;
  assert.equal(see.selectedOptions[0]!.textContent, "Gold and above", "opens on the tier it is set to");
  await choose(see, "supporters");
  await choose(post, [...post.options].find((o) => o.textContent === "Gold and above")!.value);
  sent = [];
  await act(async () => { el.querySelector('[role="dialog"] form')!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(sent.find((s) => s.method === "PATCH")!.body,
    { name: "lounge", topic: null, see: "supporters", post: "supporters", seeTier: null, postTier: "t_gold", retentionDays: 30 });
  await done();
  served.view = {};
});

test("the Runs card shows \"Put back: rename #general to #lobby\" from a fixture run", async () => {
  const { el, done } = await mount();
  const card = el.querySelector('section[aria-label="Last applied"]')!;
  assert.ok(card);
  assert.equal(text(card.querySelector("h2")), "Last applied");
  const lines = [...card.querySelectorAll("[data-line]")].map(text);
  assert.deepEqual(lines, ["Put back: rename #general to #lobby", "Create #news"]);
  await done();
});

test("the Runs card shows a run still going as \"Running since HH:MM\"; one unfinished past the run limit did not finish", async () => {
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const unfinished = (startedAt: string) => ({ ...VIEW.lastApply, startedAt, finishedAt: null, ok: null, applied: [], drift: [] });
  const recent = new Date(Date.now() - 60_000).toISOString();
  served.view = { lastApply: unfinished(recent) };
  let m = await mount();
  try {
    const status = text(m.el.querySelector('section[aria-label="Last applied"] [data-run-status]'));
    assert.equal(status, `Running since ${hhmm(recent)}.`);
  } finally { await m.done(); }
  const stale = new Date(Date.now() - 30 * 60_000).toISOString();
  served.view = { lastApply: unfinished(stale) };
  m = await mount();
  try {
    const status = text(m.el.querySelector('section[aria-label="Last applied"] [data-run-status]'));
    assert.equal(status, `Started at ${hhmm(stale)} and did not finish.`);
  } finally { served.view = {}; await m.done(); }
});

/** A finished apply run that the homeserver refused three changes in: #general by its room id, #news
 *  by its label only (a room still being made has none), #lounge by a link whose room id is the
 *  category's; #clips was changed without trouble, and a category's own refusal marks no channel. */
const failed = (label: string, roomId: string | null, message: string) => ({ op: "warn", code: "op_failed", roomId, label, failed: { op: "setName", status: 403, errcode: "M_FORBIDDEN", body: "" }, message });
const STOPPED = {
  ...VIEW.lastApply, id: 5, startedAt: "2026-10-23T14:02:00Z", finishedAt: "2026-10-23T14:02:09Z", ok: false,
  error: "3 changes the homeserver refused (#general, #news, #lounge); every other room was done",
  applied: [{ op: "setTopic", roomId: "!c:example.tv", label: "#clips", said: "set the topic of #clips" }],
  drift: [
    failed("#general", "!g:example.tv", "could not rename #general (the homeserver answered 403 M_FORBIDDEN); the rest of #general waits for the next run"),
    failed("#news", null, "could not create #news (the homeserver answered 429 M_LIMIT_EXCEEDED); the rest of #news waits for the next run"),
    failed("#lounge", "!talk:example.tv", "could not put #lounge in the category Talk (the homeserver answered 403 M_FORBIDDEN); the rest of #lounge waits for the next run"),
  ],
};
const STOPPED_ROOMS = VIEW.rooms.map((r) => (r.id === 11 ? { ...r, matrixRoomId: "!g:example.tv" } : r.id === 21 ? { ...r, matrixRoomId: "!c:example.tv" } : r));
const refusedMarks = (el: Element) => [...el.querySelectorAll('section[aria-label="Channels and categories"] li[data-room] [data-state-label]')]
  .filter((m) => text(m) === "Refused").map((m) => ({ room: m.closest("li[data-room]")!.getAttribute("data-room"), why: m.getAttribute("aria-description"), title: m.getAttribute("title") }));

test("a stopped run says Stopped, when, and how many were refused on its title row, and marks exactly the refused channels' rows", async () => {
  served.view = { lastApply: STOPPED, rooms: STOPPED_ROOMS };
  const { el, done } = await mount();
  try {
    const card = el.querySelector('section[aria-label="Last applied"]')!;
    const row = card.querySelector("h2")!.parentElement!;
    const labels = [...row.querySelectorAll("[data-state-label]")].map(text);
    assert.deepEqual(labels, ["Stopped", "3 refused"]);
    assert.deepEqual([...row.querySelector("[data-run-status]")!.children].map(text).map((t) => t.replace(/^\d+d ago$/, "Nd ago")), ["Stopped", "Nd ago", "3 refused"]);
    assert.doesNotMatch(text(card), /homeserver refused|every other room was done/, "the sentence naming every room is gone");
    const marks = refusedMarks(el);
    assert.deepEqual(marks.map((m) => m.room).sort(), ["11", "12", "13"], "general, lounge and news; not clips, which was changed without trouble");
    const general = marks.find((m) => m.room === "11")!;
    assert.equal(general.why, "Could not rename #general (the homeserver answered 403 M_FORBIDDEN); the rest of #general waits for the next run", "the channel's own line of the run");
    assert.equal(general.title, general.why);
    assert.match(marks.find((m) => m.room === "13")!.why!, /^Could not create #news/);
    assert.match(marks.find((m) => m.room === "12")!.why!, /^Could not put #lounge in the category Talk/);
    // The fold is still the full log: every change, the refused ones and the done one.
    const fold = card.querySelector("details")!;
    assert.equal(text(fold.querySelector("summary")), "Changes (4)");
    const lines = [...fold.querySelectorAll("[data-line]")].map(text);
    assert.deepEqual(lines, ["Set the topic of #clips", ...STOPPED.drift.map((d) => d.message.charAt(0).toUpperCase() + d.message.slice(1))]);
  } finally { served.view = {}; await done(); }
});

test("a clean run says Done with no count and marks no row; a run stopped for its own reason still says why", async () => {
  served.view = { rooms: STOPPED_ROOMS };
  let m = await mount();
  try {
    const row = m.el.querySelector('section[aria-label="Last applied"] h2')!.parentElement!;
    assert.deepEqual([...row.querySelectorAll("[data-state-label]")].map(text), ["Done"]);
    assert.deepEqual(refusedMarks(m.el), []);
  } finally { await m.done(); }
  served.view = { lastApply: { ...STOPPED, error: "the site did not send its ban marker; nothing applied", drift: [] }, rooms: STOPPED_ROOMS };
  m = await mount();
  try {
    const card = m.el.querySelector('section[aria-label="Last applied"]')!;
    assert.deepEqual([...card.querySelectorAll("[data-state-label]")].map(text), ["Stopped"]);
    assert.match(text(card), /The site did not send its ban marker; nothing applied/);
    assert.deepEqual(refusedMarks(m.el), []);
  } finally { served.view = {}; await m.done(); }
});

test("no run yet: the card says Never, with no outcome label, and no row is marked", async () => {
  served.view = { lastApply: null };
  const { el, done } = await mount();
  try {
    const card = el.querySelector('section[aria-label="Last applied"]')!;
    assert.equal(text(card.querySelector("h2")!.parentElement!.querySelector("[data-run-status]")), "");
    assert.equal(card.querySelectorAll("[data-state-label]").length, 0);
    assert.match(text(card), /Never/);
    assert.deepEqual(refusedMarks(el), []);
  } finally { served.view = {}; await done(); }
});

test("archive and delete ask first, in the panel's words; delete waits for the typed name", async () => {
  const { el, done } = await mount();
  const row = el.querySelector('li[data-room="13"]')!;
  await click([...row.querySelectorAll("button")].find((b) => text(b) === "Archive")!);
  assert.match(text(el.querySelector('[role="dialog"][aria-label="Archive #news"]')), /Hide #news from the community and keep its messages\? People can no longer post in it\./);
  await click([...el.querySelectorAll('[role="dialog"] button')].find((b) => text(b) === "Cancel")!);
  await click([...el.querySelector('li[data-room="13"]')!.querySelectorAll("button")].find((b) => text(b) === "Delete")!);
  const d = el.querySelector('[role="dialog"][aria-label="Delete #news"]')!;
  assert.match(text(d), /Delete #news and its messages for everyone\? Type the channel name to confirm\./);
  assert.doesNotMatch(text(d), /never created on the server/, "the consequence only, no reassurance line (task 103)");
  const go = [...d.querySelectorAll("button")].find((b) => text(b) === "Delete")! as HTMLButtonElement;
  assert.equal(go.disabled, true, "nothing typed yet");
  const input = d.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "news");
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.equal(go.disabled, false);
  sent = [];
  await click(go);
  assert.deepEqual(sent[0], { url: "/api/admin/community/rooms/13", method: "DELETE", body: { confirm: "news" } });
  await done();
});

test("moving a channel up writes an order key between its new neighbours", async () => {
  const { el, done } = await mount();
  sent = [];
  await click([...el.querySelector('li[data-room="13"]')!.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Move news up")!);
  const p = sent.find((s) => s.url === "/api/admin/community/rooms/13")!;
  assert.equal(p.method, "PATCH");
  const key = (p.body as { orderKey: string }).orderKey;
  assert.ok(key > "a0" && key < "a1", `between general and lounge: ${key}`);
  await done();
});

test("a save on an install whose reconciler is off says the change waits for it", async () => {
  served.view = { reconciler: false, canAsk: false };
  served.requestedAt = null;
  const { el, done } = await mount();
  try {
    assert.doesNotMatch(text(el), /applied by the reconciler/, "no paragraph about the runs (task 103)");
    const runsOff = el.querySelector('section[aria-label="Last applied"] [data-state-label]');
    assert.equal(text(runsOff), "Runs off", "the runs' state is a label on their card");
    notes = [];
    await click([...el.querySelector('li[data-room="13"]')!.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Move news up")!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(notes, ["Saved (runs off)."]);
    assert.equal([...el.querySelectorAll("button")].filter((b) => /Check now|Apply now/.test(text(b))).length, 0, "nothing to ask without a host");
  } finally { served.view = {}; await done(); }
});

test("a save that asked the server shows Applying… until a run newer than the request is in the log", async () => {
  served.requestedAt = "2026-10-23T15:00:00Z";
  const { el, done } = await mount();
  try {
    await click([...el.querySelector('li[data-room="13"]')!.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Move news up")!);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const card = () => el.querySelector('section[aria-label="Last applied"]')!;
    assert.match(text(card()), /Applying…/, "waiting on the run (the log's newest run is older than the request)");
    // The server's run arrives; the next look finds it.
    served.view = { latestStartedAt: "2026-10-23T15:00:03Z" };
    await act(async () => { await new Promise((r) => setTimeout(r, 3_100)); });
    assert.doesNotMatch(text(card()), /Applying…/);
  } finally { served.view = {}; served.requestedAt = null; await done(); }
});

const openNew = async (el: Element) => {
  await click([...el.querySelectorAll("button")].find((b) => text(b) === "New channel")!);
  return el.querySelector('[role="dialog"][aria-label="New channel"]')!;
};
const keepChoices = (dialog: Element) => [...dialog.querySelectorAll('[role="group"][aria-label="Keep messages"] button')].map(text);

test("with no cap (0) a channel without days of its own keeps messages forever, and the picker says Forever", async () => {
  served.view = { retentionCapDays: 0 };
  const { el, done } = await mount();
  try {
    // Re-pinned by task 88: the shared line says it, once.
    assert.match(text(el.querySelector("[data-channel-defaults]")), /Keeps messages: Forever/);
    const dialog = await openNew(el);
    assert.deepEqual(keepChoices(dialog), ["Forever", "For a set time"]);
  } finally { served.view = {}; await done(); }
});

test("with a cap the picker offers the server's limit, not Forever, and days up to the cap", async () => {
  const { el, done } = await mount();
  const dialog = await openNew(el);
  assert.deepEqual(keepChoices(dialog), ["Server limit (365 days)", "For a set time"]);
  assert.match(text(dialog), /up to 365/);
  // New channels: 30 days for chat; no limit of their own for announcements and forums (ADR 0139).
  const pressed = () => text(dialog.querySelector('[role="group"][aria-label="Keep messages"] button[aria-pressed="true"]'));
  assert.equal(pressed(), "For a set time");
  const kind = (label: string) => [...dialog.querySelectorAll('[role="group"][aria-label="Kind"] button')].find((b) => text(b) === label)!;
  await click(kind("Announcement"));
  assert.equal(pressed(), "Server limit (365 days)");
  await click(kind("Forum"));
  assert.equal(pressed(), "Server limit (365 days)");
  await click(kind("Text"));
  assert.equal(pressed(), "For a set time");
  await done();
});

test("Announcement then back to Text restores the post rule the user had chosen", async () => {
  const { el, done } = await mount();
  const dialog = await openNew(el);
  const post = dialog.querySelector('select[aria-label="Who can post"]') as HTMLSelectElement;
  await choose(post, "supporters");
  const kind = (label: string) => [...dialog.querySelectorAll('[role="group"][aria-label="Kind"] button')].find((b) => text(b) === label)!;
  await click(kind("Announcement"));
  assert.equal((dialog.querySelector('select[aria-label="Who can post"]') as HTMLSelectElement).value, "mods");
  await click(kind("Text"));
  assert.equal((dialog.querySelector('select[aria-label="Who can post"]') as HTMLSelectElement).value, "supporters", "the user's choice, not Mods and above");
  await click(kind("Announcement"));
  await click(kind("Forum"));
  assert.equal((dialog.querySelector('select[aria-label="Who can post"]') as HTMLSelectElement).value, "supporters");
  await done();
});

test("Check now asks for a check, is disabled while it waits, and a refused check says so as a check", async () => {
  served.requestedAt = null;
  const { el, done } = await mount();
  try {
    const btnNamed = (n: string) => [...el.querySelectorAll('section[aria-label="Last applied"] button')].find((b) => text(b) === n) as HTMLButtonElement;
    sent = [];
    // The reconcile route answers like a save does here; give it a time so the page waits.
    served.requestedAt = "2026-10-23T15:00:00Z";
    await click(btnNamed("Check now"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(sent.find((s) => s.url === "/api/admin/community/reconcile")?.body, { mode: "report" });
    assert.match(text(el.querySelector('section[aria-label="Last applied"]')), /Checking…/);
    assert.equal(btnNamed("Check now").disabled, true, "no second check while one is pending");
    assert.equal(btnNamed("Apply now").disabled, true);
    // The host could not start the check: said as a check, read from the check's own answer.
    served.view = { hostReport: { ok: false, at: "2026-10-23T15:00:01Z", message: "the community account is not registered" },
      host: { ok: true, at: "2026-10-23T15:00:01Z", message: "started" } };
    await act(async () => { await new Promise((r) => setTimeout(r, 3_100)); });
    const card = text(el.querySelector('section[aria-label="Last applied"]'));
    assert.match(card, /Not checked: the community account is not registered/);
    assert.doesNotMatch(card, /Not applied/);
    assert.equal(btnNamed("Check now").disabled, false);
  } finally { served.view = {}; served.requestedAt = null; await done(); }
});

const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
};

test("Roles: each built-in role's label says what it may do, in a few words; nothing under it (task 101 review B)", async () => {
  const { el, done } = await mount();
  try {
    const powers = (k: string) => el.querySelector(`li[data-role="${k}"] [data-role-powers]`)?.textContent?.trim() ?? null;
    assert.equal(powers("creator"), "· everything, never listed");
    assert.equal(powers("admin"), "· everything");
    assert.equal(powers("member"), "· posts, reacts, uploads");
    for (const k of ["creator", "admin", "member"]) {
      const li = el.querySelector(`li[data-role="${k}"]`)!;
      assert.ok(li.querySelector("[data-row-label] [data-role-powers]"), `${k}: part of the label, not a line under it`);
      assert.equal(li.querySelectorAll("p").length, 0, `${k}: no paragraph`);
    }
  } finally { await done(); }
});

test("Roles: a role's name, colour and own group are edited in place; its level and key are not", async () => {
  served.requestedAt = "2026-10-23T15:00:00Z";
  const { el, done } = await mount();
  try {
    const row = () => el.querySelector('section[aria-label="Roles"] li[data-role="admin"]')!;
    // Re-pinned by task 88: the Creator's row has its "?" now; it has no Edit (and === keeps a miss cheap).
    assert.ok(el.querySelector('li[data-role="creator"] button[aria-label^="Edit"]') === null, "the Creator is never edited");
    await click(row().querySelector('button[aria-label="Edit Admin"]')!);
    const form = row().querySelector('form[aria-label="Edit Admin"]')!;
    assert.ok(form, "the row opens its editor");
    assert.equal(form.querySelectorAll("input").length, 1, "the name only: no level, no key, and no colour until one is chosen");
    const name = form.querySelector('input[aria-label="Name"]') as HTMLInputElement;
    const saveBtn = () => [...form.querySelectorAll("button")].find((b) => text(b) === "Save") as HTMLButtonElement;
    // Save is off with the reason beside it, tied to the button.
    const reason = () => {
      const id = saveBtn().getAttribute("aria-describedby");
      return id ? form.querySelector(`#${id}`)?.textContent ?? null : null;
    };
    await typeInto(name, "   ");
    assert.equal(saveBtn().disabled, true, "a role needs a name");
    assert.equal(reason(), "A role needs a name.");
    await typeInto(name, "x".repeat(41));
    assert.equal(saveBtn().disabled, true, "40 characters at most");
    assert.equal(reason(), "A name is 40 characters at most.");
    await typeInto(name, "Owner");
    assert.equal(reason(), null, "nothing to fix: no reason, and Save is on");
    await click(form.querySelector('[role="switch"][aria-label="Use a color"]')!);
    assert.equal(form.querySelectorAll("input").length, 3, "the colour's picker and its text beside the name");
    const colourText = form.querySelector('input[type="text"]:not([aria-label="Name"])') as HTMLInputElement;
    // A half-typed colour never reaches the role (the picker passes on whole colours only): Save stays on.
    await typeInto(colourText, "#33AA5");
    assert.equal(saveBtn().disabled, false);
    assert.equal(reason(), null);
    await typeInto(colourText, "#33AA55");
    const hoist = form.querySelector('[role="switch"][aria-label="Own group in member list"]')!;
    assert.equal(hoist.getAttribute("aria-checked"), "true", "Admin starts listed apart");
    await click(hoist);
    sent = []; notes = [];
    await click(saveBtn());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(sent.filter((s) => s.method === "PATCH").map((s) => [s.url, s.body]), [
      ["/api/admin/community/roles/admin", { label: "Owner", colour: "#33aa55", hoist: false }],
    ]);
    assert.deepEqual(notes, ["Saved."], "the same save as every Community change: database first, then the host");
    assert.ok((row().querySelector("form")) === null, "the editor closes on a save");

    // No colour: the switch off sends null.
    await click(el.querySelector('section[aria-label="Roles"] li[data-role="member"] button[aria-label="Edit Member"]')!);
    const memberForm = el.querySelector('form[aria-label="Edit Member"]')!;
    assert.equal(memberForm.querySelector('[role="switch"][aria-label="Use a color"]')!.getAttribute("aria-checked"), "false");
    sent = [];
    await click([...memberForm.querySelectorAll("button")].find((b) => text(b) === "Save")!);
    assert.deepEqual(sent.filter((s) => s.method === "PATCH").map((s) => s.body), [{ label: "Member", colour: null, hoist: false }]);
  } finally { served.requestedAt = null; await done(); }
});

// ── Made outside the site (task 85) ───────────────────────────────────────────────────────────
// The prod shape (ids made up): a check that found a room with no name not in the panel and two
// accounts banned by hand across rooms. Before, all of it was one undifferentiated list of lines with
// no scroll box and nothing to do; now each kind is a titled group with its actions, bans per account.
const G = "@ghost_fix:example.tv", P = "@puppet_7:example.tv";
const handBan = (userId: string, rid: string, label: string) => ({ kind: "ban", roomId: rid, userId, label, eventId: `$${rid.slice(1, 4)}`, said: `${userId} is banned from ${label}, but not by the site: left as it is` });
const OUTSIDE_DRIFT = [
  { op: "warn", code: "not_in_panel", roomId: "!strayA:example.tv", label: "!strayA:example.tv", message: "!strayA:example.tv is in the community but not in the panel; adopt imports it" },
  handBan(G, "!hub:example.tv", "the community"), handBan(P, "!hub:example.tv", "the community"), handBan(P, "!gen:example.tv", "#General"), handBan(P, "!tec:example.tv", "#Tech"),
];
const outsideView = (decided: Record<string, unknown> = {}) => ({
  open: { bans: [{ userId: G, rooms: [{ roomId: "!hub:example.tv", label: "the community" }], liftable: true },
    { userId: P, rooms: [{ roomId: "!hub:example.tv", label: "the community" }, { roomId: "!gen:example.tv", label: "#General" }, { roomId: "!tec:example.tv", label: "#Tech" }], liftable: true }],
    rooms: [{ roomId: "!strayA:example.tv", label: "!strayA:example.tv" }] },
  decided: { kept: [], unbanning: [], adopting: [], leftOut: [], ...decided },
  counts: { banAccounts: 2, banRooms: 4, rooms: 1 },
});
const nowIso = () => new Date().toISOString();

test("Made outside the site: a titled group per kind, bans per account with the rooms inside, each with its actions, in a box that scrolls", async () => {
  served.view = { lastReport: { id: 9, mode: "report", startedAt: nowIso(), finishedAt: nowIso(), ok: true, error: null, drift: OUTSIDE_DRIFT, applied: [] },
    outside: outsideView() };
  const { el, done } = await mount();
  const card = el.querySelector("[data-outside]")!;
  assert.ok(card, "the card");
  const bans = card.querySelector('[data-outside-group="bans"]')!, rooms = card.querySelector('[data-outside-group="rooms"]')!;
  assert.match(bans.querySelector("h3")!.textContent!, /^Bans made outside the site · 2 accounts$/);
  assert.match(rooms.querySelector("h3")!.textContent!, /^Rooms not in the panel · 1 room$/);
  // No paragraph on what Keep, Unban, Adopt and Leave out do (task 103: the wiki's).
  assert.doesNotMatch(card.textContent!, /records the ban as its own|the next run adds the room|The site did not make them/);
  // One entry per account, its rooms inside.
  const p = card.querySelector(`[data-outside-ban="${P}"]`)!;
  assert.match(p.textContent!, /Banned in 3 rooms: the community, #General, #Tech/);
  assert.equal(card.querySelectorAll("[data-outside-ban]").length, 2);
  assert.match(card.querySelector("[data-outside-room]")!.textContent!, /a room with no name \(!strayA:example\.tv\)/);
  // The box scrolls; the page does not grow with it.
  const box = card.querySelector("[data-outside-scroll]")!;
  assert.match(box.className, /max-h-\[min\(24rem,60dvh\)\]/);
  assert.match(box.className, /overflow-y-auto/);
  // The runs card no longer lists them line by line; it points here.
  const runs = el.querySelector('[aria-label="Last applied"]')!;
  assert.doesNotMatch(runs.textContent!, /but not by the site|not in the panel; adopt imports it/);
  assert.ok(runs.querySelector("[data-outside-pointer]") === null, "no pointer line: the card is right below (task 103)");
  assert.match(runs.textContent!, /Everything else matches\./);
  await done();
  served.view = {};
});

test("Keep posts at once; Unban asks first and then waits for the run like a save; Adopt and Leave out post their decision", async () => {
  served.view = { outside: outsideView() };
  served.requestedAt = new Date(Date.now() + 60_000).toISOString();
  sent = []; notes = [];
  const { el, done } = await mount();
  const click = (b: Element) => act(async () => { (b as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); });
  const row = (who: string) => el.querySelector(`[data-outside-ban="${who}"]`)!;
  await click(row(G).querySelector('[data-decide="keep"]')!);
  const posts = () => sent.filter((x) => x.url === "/api/admin/community/outside");
  assert.deepEqual(posts()[0]!.body, { kind: "ban", userId: G, decision: "keep" });
  const unban = row(P).querySelector('[data-decide="unban"]')!;
  await click(unban);
  assert.equal(posts().length, 1, "Unban asks first");
  assert.match(unban.textContent!, /^Unban in 3 rooms\?$/);
  await click(unban);
  assert.deepEqual(posts()[1]!.body, { kind: "ban", userId: P, decision: "unban" });
  assert.ok(notes.includes("Unban saved."), notes.join(" | "));
  await click(el.querySelector('[data-outside-room] [data-decide="leave_out"]')!);
  await click(el.querySelector('[data-outside-room] [data-decide="adopt"]')!);
  assert.deepEqual(posts().slice(2).map((x) => x.body), [{ kind: "room", roomId: "!strayA:example.tv", decision: "leave_out" }, { kind: "room", roomId: "!strayA:example.tv", decision: "adopt" }]);
  await done();
  // Runs from a reconciler older than the ban event ids: no Unban offered (the core could not tell the bans apart).
  const old = outsideView();
  old.open.bans[1]!.liftable = false;
  served.view = { outside: old };
  const m2 = await mount();
  const r2 = m2.el.querySelector(`[data-outside-ban="${P}"]`)!;
  assert.ok((r2.querySelector('[data-decide="unban"]')) === null);
  assert.equal(r2.querySelector("[data-no-unban]")!.textContent, "Needs an update", "a state label, not a sentence (task 103)");
  assert.ok(r2.querySelector('[data-decide="keep"]'), "Keep still works");
  await m2.done();
  served.view = {}; served.requestedAt = null;
});

test("decided ones fold away under Decided with Undo; nothing outside the site, no card at all", async () => {
  served.view = { outside: { ...outsideView({ kept: [{ userId: G, rooms: [{ roomId: "!hub:example.tv", label: "the community" }] }], leftOut: [{ roomId: "!strayB:example.tv", label: "#old" }] }),
    open: { bans: [], rooms: [] }, counts: { banAccounts: 0, banRooms: 0, rooms: 0 } } };
  let m = await mount();
  const card = m.el.querySelector("[data-outside]")!;
  assert.doesNotMatch(card.textContent!, /has been decided/, "nothing open: only the Decided fold (task 103)");
  assert.match(card.querySelector('[data-decided="keep"]')!.textContent!, /kept as the site's own, in the community\.Undo/);
  assert.match(card.querySelector('[data-decided="leave_out"]')!.textContent!, /#old: left out\./);
  assert.equal(card.querySelector("details")?.open, false, "folded");
  await m.done();
  served.view = { outside: { ...outsideView(), open: { bans: [], rooms: [] }, counts: { banAccounts: 0, banRooms: 0, rooms: 0 } } };
  m = await mount();
  assert.ok((m.el.querySelector("[data-outside]")) === null);
  await m.done();
  served.view = {};
});

test("the run's lines are a log: behind one control that opens it, closed at first, its summary counting them (task 103)", async () => {
  const { el, done } = await mount();
  const card = el.querySelector('section[aria-label="Last applied"]')!;
  const fold = card.querySelector("details");
  assert.ok(fold, "the lines sit in a fold");
  assert.equal(fold!.open, false, "closed at first: the page shows where the run stands, not its whole log");
  assert.equal(text(fold!.querySelector("summary")), "Changes (2)");
  const lines = fold!.querySelector("[data-run-lines]");
  assert.ok(lines, "the lines are inside the fold");
  assert.match(lines!.className, /max-h-\[min\(16rem,50dvh\)\] overflow-y-auto/);
  assert.ok(card.querySelector("[data-run-status]")!.closest("details") === null, "the status stays in the open");
  await done();
});

test("the move arrows are whole (task 85): one horizontal padding on the button, not the shared 10px AND none — the 10px won and left the arrow 2px wide — and the arrow is the row's own icon size, each named", async () => {
  const { el, done } = await mount();
  const arrows = [...el.querySelectorAll<HTMLButtonElement>('button[aria-label^="Move "]')].filter((b) => / (up|down)$/.test(b.getAttribute("aria-label")!));
  assert.ok(arrows.length >= 6, "vacuity: the category and channel arrows");
  assert.ok(arrows.some((b) => b.getAttribute("aria-label") === "Move general up"), "named for the channel");
  assert.ok(arrows.some((b) => b.getAttribute("aria-label") === "Move Talk down"), "named for the category");
  const rowIcon = el.querySelector('li[data-room="13"] svg[aria-label]')!;
  for (const b of arrows) {
    const pads = b.className.split(/\s+/).filter((c) => /^p[xlr]?-/.test(c));
    assert.deepEqual(pads, ["px-0"], `${b.getAttribute("aria-label")}: ${b.className}`);
    const svg = b.querySelector("svg")!;
    assert.equal(svg.getAttribute("width"), rowIcon.getAttribute("width"), "the same size as the row's own icon");
  }
  await done();
});

test("no Matrix words where a streamer reads", () => {
  // Each file's own last lines: a short read cannot pass the negative scan below (the vacuity anchor).
  const END: Record<string, RegExp> = {
    "CommunityPanel.tsx": /\{inst && <KeyCards [^\n]*\/>\}\n {4}<\/>\n {2}\);\n\}\n$/,
    "ChannelsPage.tsx": /\n {4}<\/Card>\n {2}\);\n\}\n$/,
    "ChannelDialog.tsx": /\n {6}<\/form>\n {4}<\/Inset>\n {2}\);\n\}\n$/,
    "RolesPage.tsx": /\n {4}<\/Card>\n {2}\);\n\}\n$/,
    "RunsCard.tsx": /\n {4}<\/Card>\n {2}\);\n\}\n$/,
    "OutsideCard.tsx": /\n {6}<\/div>\n {4}<\/Card>\n {2}\);\n\}\n$/,
    "../../lib/community/communityWords.ts": /return kind === "text" \? Math\.min\(30, keepMaxDays\(cap\)\) : null;\n\}\n$/,
  };
  for (const [f, end] of Object.entries(END)) {
    const src = readFileSync(join(here, f), "utf8");
    assert.match(src, end, `vacuity: ${f} was read to its end`);
    const strings = [...src.matchAll(/"([^"\n]{3,})"|>([^<>{}\n]{3,})</g)].map((m) => m[1] ?? m[2]).join(" | ");
    assert.doesNotMatch(strings, /power level|join rule|state event|m\.room|appservice|—/i, f);
  }
});
