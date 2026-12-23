// The Stream tab's Announcement card, mounted: the everyday controls of the go-live announcement
// (the two switches, the go-live message with its live preview, posting by hand, the newest posts)
// write the same settings keys and post through the same admin route as before; while the setup is
// not done the card shows one line and a jump to the setup page instead of switches that do nothing.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/stream/streamAnnounce.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
// dispatchClaimable builds the event with the bare global CustomEvent; point it at jsdom's realm.
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;
// next/link's prefetch schedules through `self.requestIdleCallback`; jsdom's globals have no `self`.
(globalThis as unknown as { self: unknown }).self ??= globalThis;
const { StreamAnnounce } = await import("./StreamAnnounce.tsx");
const { createRoot } = await import("react-dom/client");

const ROOMS = [{ id: "!alerts:site.test", name: "Alerts" }];
const OK = { status: "ok", detail: "posts in Alerts as @ann:site.test (power 50); the go-live post is on, the ping on", fix: "Admin Panel → Utility → Announcements: …" };
const post = (status: string, extra: Record<string, unknown> = {}) => ({ id: "9", kind: "manual", status, ping: false, tries: 1, error: null, text: "x", at: "2026-11-09T10:00:00Z", doneAt: null, nextAt: null, ...extra });
const FACTS = { streamer: "Streamer", title: "Platform title", platforms: ["Twitch", "YouTube"], link: "https://site.test", site: "Site" };
const sw = (on: boolean, env: string | null = null) => ({ on, env });
let view: Record<string, unknown>;
let sent: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
let answer: { status: number; body: Record<string, unknown> } = { status: 200, body: { post: post("sent") } };
let confirmed = true;
let failNext = false;
const reset = (v: Record<string, unknown> = {}) => {
  view = {
    on: true, roomId: "!alerts:site.test", rooms: ROOMS, check: OK, recent: [], ready: true,
    everyday: { onGoLive: sw(false), ping: sw(false), template: { value: null, stored: false, env: null } },
    preview: FACTS, ...v,
  };
  sent = []; answer = { status: 200, body: { post: post("sent") } }; confirmed = true; failNext = false;
};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  sent.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (failNext && method !== "GET") { failNext = false; return Response.json({ error: "the database did not answer" }, { status: 500 }); }
  if (String(url).startsWith("/api/admin/announce") && method === "GET") return Response.json(view);
  if (String(url).startsWith("/api/admin/instance/")) return Response.json({ ok: true });
  return Response.json(answer.body, { status: answer.status });
}) as typeof fetch;
(dom.window as unknown as { confirm: () => boolean }).confirm = () => confirmed;
(globalThis as unknown as { window: { confirm: () => boolean } }).window.confirm = () => confirmed;

async function mount(props: { active?: boolean; infoTitle?: string } = {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  const render = async (p: { active?: boolean; infoTitle?: string }) => {
    await act(async () => { root.render(React.createElement(StreamAnnounce, { active: p.active ?? true, infoTitle: p.infoTitle ?? "" })); });
    await settle();
  };
  await render(props);
  return { el, render, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const text = (n: Element | null | undefined) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (el: Element, words: string) => [...el.querySelectorAll("button")].find((b) => text(b) === words) as HTMLButtonElement | undefined;
const sw$ = (el: Element, label: string) => el.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement | null;
const settle = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); });
const writes = () => sent.filter((s) => s.method !== "GET");
const reads = () => sent.filter((s) => s.method === "GET");
const preview = (el: Element) => (el.querySelector("[data-announce-preview]")?.textContent ?? "");
async function type(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  await act(async () => { el.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
}
const GO = "Announce when the stream goes live";
const PING = "Ping everyone when the stream goes live";

// ── while the setup is not done: one line, a way to the setup, nothing dead ──────────────────────
test("module off: one plain line and the jump to the setup page; no switch, no box, no button", async () => {
  reset({ on: false, ready: false });
  const m = await mount();
  try {
    const line = m.el.querySelector("[data-announce-setup]");
    // Re-pinned by task 101: a state word and the jump, no sentence.
    assert.equal(text(line), "Off. Set up");
    const jump = m.el.querySelector('[data-admin-jump="announcements"]');
    assert.ok(jump, "a jump to Admin → Announcements → Going live and devices");
    assert.equal(jump!.getAttribute("href"), "/admin?at=announcements");
    assert.equal(m.el.querySelectorAll('[role="switch"]').length, 0);
    assert.equal(m.el.querySelectorAll("textarea").length, 0);
    assert.equal(m.el.querySelectorAll("button").length, 0);
  } finally { await m.done(); }
});

test("setup red (no room): the Doctor's own words in the one line, and no switches", async () => {
  reset({ ready: false, roomId: null, check: { status: "fail", detail: "no room is chosen", fix: "…" } });
  const m = await mount();
  try {
    assert.match(text(m.el.querySelector("[data-announce-setup]")), /no room is chosen/);
    assert.ok(m.el.querySelector('[data-admin-jump="announcements"]'));
    assert.equal(m.el.querySelectorAll('[role="switch"]').length, 0);
    assert.equal(m.el.querySelectorAll("textarea").length, 0);
  } finally { await m.done(); }
});

test("an inactive tab asks for nothing", async () => {
  reset();
  const m = await mount({ active: false });
  try { assert.deepEqual(sent, []); } finally { await m.done(); }
});

test("ready: the card names who the posts go out as — the owner's own account, or the separate one", async () => {
  reset({ postAs: { mode: "me", env: null, me: { userId: "@casey:site.test", name: "Casey", since: "2026-11-10T12:00:00Z" }, account: null } });
  let m = await mount();
  try { assert.equal(text(m.el.querySelector("[data-announce-poster]")), "Posts as Casey."); } finally { await m.done(); }
  reset({ postAs: { mode: "account", env: null, me: null, account: "@announce:site.test" } });
  m = await mount();
  try { assert.equal(text(m.el.querySelector("[data-announce-poster]")), "Posts as @announce:site.test."); } finally { await m.done(); }
});

// ── the switches ───────────────────────────────────────────────────────────────────────────────────
test("ready: both switches, as the server has them; a flip writes the SAME settings key through the admin writer", async () => {
  reset({ everyday: { onGoLive: sw(false), ping: sw(true), template: { value: null, stored: false, env: null } } });
  const m = await mount();
  try {
    assert.ok((m.el.querySelector("[data-announce-setup]")) === null);
    assert.equal(sw$(m.el, GO)!.getAttribute("aria-checked"), "false");
    assert.equal(sw$(m.el, PING)!.getAttribute("aria-checked"), "true");
    assert.ok(reads().every((r) => r.url === "/api/admin/announce?preview=1"), JSON.stringify(reads()));
    (view.everyday as Record<string, unknown>).onGoLive = sw(true);
    await act(async () => { sw$(m.el, GO)!.click(); });
    await settle();
    assert.deepEqual(writes(), [{ url: "/api/admin/instance/announce.onGoLive", method: "PUT", body: { value: true } }]);
    assert.equal(sw$(m.el, GO)!.getAttribute("aria-checked"), "true", "read back from the server after the save");
    await act(async () => { sw$(m.el, PING)!.click(); });
    await settle();
    assert.deepEqual(writes()[1], { url: "/api/admin/instance/announce.ping", method: "PUT", body: { value: false } });
  } finally { await m.done(); }
});

// Re-pinned by task 101: the server-set switch is locked — the lock mark and its state, no line on where.
test("a switch set on the server has no toggle here: it shows locked, with its state", async () => {
  reset({ everyday: { onGoLive: sw(true, "ANNOUNCE_ON_GO_LIVE"), ping: sw(false), template: { value: null, stored: false, env: null } } });
  const m = await mount();
  try {
    assert.equal(sw$(m.el, GO), null);
    const row = m.el.querySelector('[data-announce-row="onGoLive"]');
    assert.ok(row?.querySelector("[data-locked-mark]"), "the lock mark");
    assert.match(text(row?.querySelector("[data-locked-switch]")), /^On$/);
    assert.doesNotMatch(text(row), /set on the server|ANNOUNCE_ON_GO_LIVE/);
    assert.ok(sw$(m.el, PING));
  } finally { await m.done(); }
});

test("the ping switch stays reachable while the Doctor is red ONLY for the ping's power, with the red line beside it", async () => {
  reset({ check: { status: "fail", detail: "@ann:site.test has power 0 in Alerts; notifying everyone needs 50, so the go-live ping would reach nobody", fix: "…" },
    everyday: { onGoLive: sw(true), ping: sw(true), template: { value: null, stored: false, env: null } } });
  const m = await mount();
  try {
    assert.ok(sw$(m.el, PING), "turning the ping off clears the red: the switch is there");
    const red = m.el.querySelector('[data-announce-row="ping"] [data-announce-check="fail"]');
    assert.match(text(red), /would reach nobody/);
  } finally { await m.done(); }
});

test("an amber verdict (the last go-live post was not sent) shows under the switches; an ok one says nothing", async () => {
  reset({ check: { status: "warn", detail: "the last go-live post was not sent: the homeserver did not answer", fix: "…" } });
  let m = await mount();
  try { assert.match(text(m.el.querySelector('[data-announce-check="warn"]')), /the last go-live post was not sent/); } finally { await m.done(); }
  reset();
  m = await mount();
  try { assert.ok((m.el.querySelector("[data-announce-check]")) === null); } finally { await m.done(); }
});

// ── the go-live message and its preview ───────────────────────────────────────────────────────────
test("the preview is the exact post: the default message with what the site knows, and @room while the ping is on", async () => {
  reset();
  let m = await mount();
  try {
    assert.equal(preview(m.el), "Streamer is live: Platform title\nOn Twitch and YouTube\nhttps://site.test");
  } finally { await m.done(); }
  reset({ everyday: { onGoLive: sw(true), ping: sw(true), template: { value: null, stored: false, env: null } } });
  m = await mount();
  try {
    assert.match(preview(m.el), /^@room Streamer is live: Platform title\n/);
  } finally { await m.done(); }
});

test("the title typed in the Stream info card is the preview's title, marked as not sent (a label, not a sentence)", async () => {
  reset();
  const m = await mount({ infoTitle: "Typed in Stream info" });
  try {
    assert.match(preview(m.el), /^Streamer is live: Typed in Stream info\n/);
    // Re-pinned by task 101's review (F): the hint sentence became the preview's state label.
    assert.equal(text(m.el.querySelector("[data-announce-title-note]")), "Title not sent");
    assert.ok(m.el.querySelector("[data-announce-title-note] [data-state-label]"), "a state label");
    assert.doesNotMatch(text(m.el), /Send the title to the platforms first/);
    await m.render({ infoTitle: "" });
    assert.match(preview(m.el), /^Streamer is live: Platform title\n/);
    assert.ok((m.el.querySelector("[data-announce-title-note]")) === null);
  } finally { await m.done(); }
});

test("editing the message: the preview follows the box; Save writes announce.template; a line with only empty placeholders is left out", async () => {
  reset({ preview: { ...FACTS, title: null } });
  const m = await mount();
  try {
    await act(async () => { button(m.el, "Edit")!.click(); });
    const box = m.el.querySelector('textarea[aria-label="Go-live message"]') as HTMLTextAreaElement;
    assert.equal(box.value, "{streamer} is live: {title}\nOn {platforms}\n{link}", "unset starts from the default");
    await type(box, "{site}: we are live!\nTitle: {title}\n{link}");
    assert.equal(preview(m.el), "Site: we are live!\nhttps://site.test");
    await act(async () => { button(m.el, "Save")!.click(); });
    await settle();
    assert.deepEqual(writes(), [{ url: "/api/admin/instance/announce.template", method: "PUT", body: { value: "{site}: we are live!\nTitle: {title}\n{link}" } }]);
  } finally { await m.done(); }
});

test("an unknown placeholder: the box says why and Save is off; a saved message offers the default back (a DELETE)", async () => {
  reset({ everyday: { onGoLive: sw(true), ping: sw(false), template: { value: "{streamer} live", stored: true, env: null } } });
  const m = await mount();
  try {
    assert.equal(preview(m.el), "Streamer live");
    await act(async () => { button(m.el, "Edit")!.click(); });
    await type(m.el.querySelector("textarea") as HTMLTextAreaElement, "{streamr} live");
    assert.match(text(m.el.querySelector("[data-announce-template-problem]")), /unknown placeholder \{streamr\}/);
    assert.ok(button(m.el, "Save")!.disabled);
    await act(async () => { button(m.el, "Use the default")!.click(); });
    await settle();
    assert.deepEqual(writes(), [{ url: "/api/admin/instance/announce.template", method: "DELETE", body: null }]);
  } finally { await m.done(); }
});

// ── posting by hand (moved from the Admin Panel, same route, same body) ──────────────────────────
test("an announcement: the ping as ticked, one key per press; a repeat after 'not posted yet' is the same post", async () => {
  reset();
  const m = await mount();
  try {
    await type(m.el.querySelector('textarea[aria-label="Announcement"]') as HTMLTextAreaElement, "Stream at 8");
    answer = { status: 200, body: { post: post("pending", { error: "the homeserver did not answer" }) } };
    await act(async () => { button(m.el, "Post")!.click(); });
    await settle();
    assert.match(text(m.el.querySelector("[data-announce-note]")), /Not posted yet: the homeserver did not answer/);
    answer = { status: 200, body: { post: post("sent") } };
    await act(async () => { button(m.el, "Post")!.click(); });
    await settle();
    const p = writes();
    assert.equal(p.length, 2);
    assert.deepEqual(p.map((x) => x.url), ["/api/admin/announce", "/api/admin/announce"]);
    assert.equal(p[0]!.body!.action, "announce");
    assert.equal(p[0]!.body!.ping, false);
    assert.equal(p[0]!.body!.text, "Stream at 8");
    assert.match(String(p[0]!.body!.key), /^ann-[0-9a-f]{24}$/);
    assert.equal(p[0]!.body!.key, p[1]!.body!.key, "the same press, the same post");
    assert.equal(text(m.el.querySelector("[data-announce-note]")), "Posted.");
    assert.equal((m.el.querySelector('textarea[aria-label="Announcement"]') as HTMLTextAreaElement).value, "", "cleared once posted");
  } finally { await m.done(); }
});

test("ping everyone asks first; a no sends nothing; a yes sends ping true", async () => {
  reset();
  const m = await mount();
  try {
    await type(m.el.querySelector('textarea[aria-label="Announcement"]') as HTMLTextAreaElement, "Going live early");
    const tick = m.el.querySelector('input[type="checkbox"][aria-label="Ping everyone with this announcement"]') as HTMLInputElement;
    await act(async () => { tick.click(); });
    confirmed = false;
    await act(async () => { button(m.el, "Post")!.click(); });
    await settle();
    assert.equal(writes().length, 0);
    confirmed = true;
    await act(async () => { button(m.el, "Post")!.click(); });
    await settle();
    assert.equal(writes().length, 1);
    assert.equal(writes()[0]!.body!.ping, true);
    assert.equal(text(m.el.querySelector("[data-announce-note]")), "Posted, and everyone was pinged.");
  } finally { await m.done(); }
});

// Task 101 (k: "why is there a historical list of prior times an alert has been sent? who cares about
// growing a list here?"): no list of posts. The newest post shows only when it was not sent.
test("no growing list of posts: nothing while the newest was sent; one red line when it was not", async () => {
  const recent = Array.from({ length: 8 }, (_, i) => post("sent", { id: String(i) }));
  reset({ recent });
  let m = await mount();
  try {
    assert.equal(m.el.querySelectorAll("[data-announce-post], [data-announce-recent]").length, 0, "no list");
    assert.ok((m.el.querySelector("[data-announce-last-failed]")) === null, "nothing to say");
  } finally { await m.done(); }
  reset({ recent: [post("failed", { error: "not in the room" }), ...recent] });
  m = await mount();
  try {
    assert.equal(text(m.el.querySelector("[data-announce-last-failed]")), "Last post not sent: not in the room");
    assert.equal(m.el.querySelectorAll("[data-announce-post]").length, 0);
  } finally { await m.done(); }
});

// Review D: a post that did not go out never vanishes — not when it was skipped or dropped rather
// than failed, and not when a newer post is still waiting — until a later post goes out.
test("the newest post that did not go out stays, with its reason, until a later post goes out; a waiting one says so", async () => {
  const sent = post("sent", { id: "s" });
  const cases: [string, unknown[], string | null, boolean][] = [
    // Re-pinned by the second review (item 5): a skipped post is a fault only when the cause is not
    // the owner's own setting. No room chosen is shown; the go-live post switched off is not.
    ["skipped, a fault", [post("skipped", { id: "k", error: "no room is chosen" }), sent], "Last post not sent: no room is chosen", false],
    ["skipped, the owner switched it off", [post("skipped", { id: "k", error: "the go-live post is switched off" }), sent], null, false],
    ["switched off after a failure: the failure still shows", [post("skipped", { id: "k", error: "the go-live post is switched off" }), post("failed", { id: "f", error: "not in the room" }), sent], "Last post not sent: not in the room", false],
    ["dropped", [post("dropped", { id: "d", error: "the stream ended before it could be posted" }), sent], "Last post not sent: the stream ended before it could be posted", false],
    ["no reason", [post("failed", { id: "f", error: null }), sent], "Last post not sent: failed", false],
    ["a newer one waiting", [post("pending", { id: "p" }), post("failed", { id: "f", error: "not in the room" }), sent], "Last post not sent: not in the room", true],
    ["only waiting", [post("pending", { id: "p" }), sent], null, true],
    ["a later one went out", [sent, post("failed", { id: "f", error: "not in the room" })], null, false],
  ];
  for (const [name, recent, line, waiting] of cases) {
    reset({ recent });
    const m = await mount();
    try {
      const got = m.el.querySelector("[data-announce-last-failed]");
      if (line === null) assert.ok(got === null, `${name}: nothing`); else assert.equal(text(got), line, name);
      assert.equal(!!m.el.querySelector("[data-announce-pending]"), waiting, `${name}: waiting`);
      if (waiting) assert.equal(text(m.el.querySelector("[data-announce-pending]")), "Posting");
      assert.equal(m.el.querySelectorAll("[data-announce-post]").length, 0, `${name}: no list`);
    } finally { await m.done(); }
  }
});

// ── restart and retry ──────────────────────────────────────────────────────────────────────────────
test("RESTART: the card closed and opened again shows what the SERVER holds, not what this card last drew", async () => {
  reset();
  let m = await mount();
  await act(async () => { sw$(m.el, GO)!.click(); });
  await settle();
  await m.done();
  // The save reached the server; a fresh card (a reload, a new tab, another admin) reads it back.
  reset({ everyday: { onGoLive: sw(true), ping: sw(false), template: { value: "{streamer} on", stored: true, env: null } } });
  m = await mount();
  try {
    assert.equal(sw$(m.el, GO)!.getAttribute("aria-checked"), "true");
    assert.equal(preview(m.el), "Streamer on");
  } finally { await m.done(); }
});

test("RETRY: a save the site refused leaves the switch as the server has it, says why, and the next flip sends again", async () => {
  reset();
  const m = await mount();
  try {
    failNext = true;
    await act(async () => { sw$(m.el, GO)!.click(); });
    await settle();
    assert.equal(sw$(m.el, GO)!.getAttribute("aria-checked"), "false", "not shown as on: it was not saved");
    assert.match(text(m.el.querySelector("[data-announce-note]")), /Not saved: the database did not answer/);
    (view.everyday as Record<string, unknown>).onGoLive = sw(true);
    await act(async () => { sw$(m.el, GO)!.click(); });
    await settle();
    assert.equal(writes().length, 2);
    assert.deepEqual(writes()[1], { url: "/api/admin/instance/announce.onGoLive", method: "PUT", body: { value: true } });
    assert.equal(sw$(m.el, GO)!.getAttribute("aria-checked"), "true");
  } finally { await m.done(); }
});

test("another admin's own account is in use: the card offers no post by hand and no message edit, the ping shows but is not changeable, with whose and why", async () => {
  const only = { post: "Announcements post as Ana. Only Ana can post one by hand; choose A separate account to share this.", change: "Announcements post as Ana. Only Ana can change the go-live message, the ping or the room; choose A separate account to share this." };
  reset({ postAs: { mode: "me", env: null, me: { userId: "@ana:site.test", name: "Ana", since: "2026-11-10T12:00:00Z" }, account: null, only } });
  const m = await mount();
  try {
    assert.ok((m.el.querySelector("textarea")) === null, "no box to type words under Ana's name");
    assert.equal(button(m.el, "Post"), undefined);
    assert.equal(button(m.el, "Edit"), undefined);
    assert.equal(text(m.el.querySelector("[data-announce-only-post]")), only.post);
    assert.equal(sw$(m.el, PING), null, "the ping switch is not offered");
    assert.match(text(m.el.querySelector('[data-announce-row="ping"]')), /Only Ana can change/);
    assert.ok(sw$(m.el, GO), "the go-live switch stays: it posts Ana's own saved message, in Ana's room");
  } finally { await m.done(); }
});

test("posting as someone's own account: the preview is the post as the server shaped it (a title left out stays out), with the line saying why", async () => {
  const line = "The stream title on Twitch was last set by Bo in Stream info, so it is left out of posts under your account. Send a title from Stream info on that account to include one.";
  const me = { mode: "me", env: null, me: { userId: "@casey:site.test", name: "Casey", since: "2026-11-10T12:00:00Z" }, account: null };
  reset({ postAs: me, preview: { ...FACTS, title: null }, words: { leftOut: [{ placeholder: "title", line }], typedTitleCounts: true } });
  let m = await mount();
  try {
    assert.equal(preview(m.el), "Streamer is live\nOn Twitch and YouTube\nhttps://site.test");
    assert.equal(text(m.el.querySelector('[data-announce-left-out="title"]')), line);
    // Casey types a title in Stream info: sent from her account it is hers, so the preview has it and the line goes.
    await m.render({ infoTitle: "Casey's own words" });
    assert.match(preview(m.el), /^Streamer is live: Casey's own words\n/);
    assert.ok(m.el.querySelector("[data-announce-left-out]") === null, "the title line goes with a typed title of hers");
  } finally { await m.done(); }
  // Another admin looking: a title THEY type would not be in Casey's post, so the preview never shows it.
  reset({ postAs: me, preview: { ...FACTS, title: null }, words: { leftOut: [{ placeholder: "title", line: line.replace("your account", "Casey's account") }], typedTitleCounts: false } });
  m = await mount({ infoTitle: "Bo's words" });
  try {
    assert.equal(preview(m.el), "Streamer is live\nOn Twitch and YouTube\nhttps://site.test");
    assert.doesNotMatch(text(m.el), /Bo's words/);
    assert.match(text(m.el.querySelector('[data-announce-left-out="title"]')), /Casey's account/);
  } finally { await m.done(); }
});

// Third review, nit: the owner's own skip is told apart by its stored wording. Old rows keep the
// wording they were written with, so a reword would silently turn them into faults: the wording is
// pinned here, and the writer and the reader are pinned to the one constant that holds it.
test("the switched-off skip's stored wording is pinned, and the writer and the reader both use the one constant", async () => {
  const { SKIPPED_SWITCHED_OFF } = await import("../../lib/announce/postOutcome.ts");
  assert.equal(SKIPPED_SWITCHED_OFF, "the go-live post is switched off", "stored in site.announcements: rewording it turns old rows into faults");
  const { readFileSync } = await import("node:fs");
  const { stripComments } = await import("../../lib/testSource.ts");
  const writer = stripComments(readFileSync(new URL("../../lib/announce/announcer.ts", import.meta.url), "utf8"));
  const reader = stripComments(readFileSync(new URL("./StreamAnnounce.tsx", import.meta.url), "utf8"));
  assert.match(writer, /!s\.onGoLive \? SKIPPED_SWITCHED_OFF :/, "the announcer writes the constant");
  assert.match(reader, /p\.error !== SKIPPED_SWITCHED_OFF/, "the Stream tab reads the constant");
  for (const src of [writer, reader]) assert.doesNotMatch(src, /"the go-live post is switched off"/, "no second copy of the words");
});
