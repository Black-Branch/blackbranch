// Admin Panel › Utility › Announcements, the page's own card, mounted: the room picker saves the
// room key, the Doctor's verdict is shown with its fix, Test asks for a test (no ping in it). The
// everyday controls (the switches, the message, posting by hand, the posts) are the Stream tab's
// Announcement card (streamAnnounce.render.test.ts); a line here says so and opens that tab.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/instance/announcePanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
// dispatchClaimable builds the event with the bare global CustomEvent; point it at jsdom's realm.
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;
const { default: AnnouncePanel } = await import("./AnnouncePanel.tsx");
const { createRoot } = await import("react-dom/client");

const ROOMS = [{ id: "!alerts:site.test", name: "Alerts" }, { id: "!general:site.test", name: "General" }];
const post = (status: string, extra: Record<string, unknown> = {}) => ({ id: "9", kind: "manual", status, ping: false, tries: 1, error: null, text: "x", at: "2026-11-09T10:00:00Z", doneAt: null, nextAt: null, ...extra });
let view: Record<string, unknown>;
let sent: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
let notes: string[] = [];
let answer: { status: number; body: Record<string, unknown> } = { status: 200, body: { post: post("sent") } };
let confirmed = true;
const reset = (v: Record<string, unknown> = {}) => {
  view = { on: true, roomId: "!alerts:site.test", rooms: ROOMS, check: { status: "ok", detail: "posts in Alerts as @ann:site.test (power 50); the go-live post is on, the ping on", fix: "Admin Panel → Utility → Announcements: …" }, recent: [], postAs: { mode: "account", env: null, me: null, account: "@ann:site.test" }, ...v };
  sent = []; notes = []; answer = { status: 200, body: { post: post("sent") } }; confirmed = true;
};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  sent.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (String(url) === "/api/admin/announce" && method === "GET") return Response.json(view);
  return Response.json(answer.body, { status: answer.status });
}) as typeof fetch;
(dom.window as unknown as { confirm: () => boolean }).confirm = () => confirmed;
(globalThis as unknown as { window: { confirm: () => boolean } }).window.confirm = () => confirmed;

async function mount(extra: Record<string, unknown> = {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(AnnouncePanel as never, { note: (m: string) => { notes.push(m); }, ...extra })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const text = (n: Element | null | undefined) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (el: Element, words: string) => [...el.querySelectorAll("button")].find((b) => text(b) === words) as HTMLButtonElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const posts = () => sent.filter((s) => s.method === "POST" || s.method === "PUT");
/** Type into a React-controlled field. */
async function type(el: HTMLTextAreaElement | HTMLSelectElement, value: string, event = "input") {
  const proto = el instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  await act(async () => { el.dispatchEvent(new dom.window.Event(event, { bubbles: true })); });
}

test("off: says so and offers nothing to press", async () => {
  reset({ on: false });
  const m = await mount();
  try {
    // Off is a state label: the switch is the card above (task 103), no sentence about it.
    assert.equal(text(m.el.querySelector("[data-state-label]")), "Off");
    assert.doesNotMatch(text(m.el), /Switch them on/);
    assert.equal(m.el.querySelectorAll("button").length, 0);
  } finally { await m.done(); }
});

test("the room picker lists the community's rooms and saves the room key", async () => {
  reset({ roomId: null });
  const m = await mount();
  try {
    const select = m.el.querySelector('select[aria-label="Announcements room"]') as HTMLSelectElement;
    assert.deepEqual([...select.options].map((o) => o.textContent), ["Choose a room…", "Alerts", "General"]);
    assert.ok(button(m.el, "Save room").disabled);
    await type(select, "!alerts:site.test", "change");
    await act(async () => { button(m.el, "Save room").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/instance/announce.roomId", method: "PUT", body: { value: "!alerts:site.test" } }]);
    assert.ok(notes.includes("Room saved."));
  } finally { await m.done(); }
});

test("the Doctor's verdict is shown; a failing one with its fix", async () => {
  reset({ check: { status: "fail", detail: "@ann:site.test has power 0 in Alerts; posting there needs 50", fix: "Admin Panel → Utility → Announcements: invite it…" } });
  const m = await mount();
  try {
    const line = m.el.querySelector("[data-announce-check]")!;
    assert.equal(line.getAttribute("data-announce-check"), "fail");
    assert.equal(text(line), "@ann:site.test has power 0 in Alerts; posting there needs 50");
    assert.match(text(m.el), /invite it…/);
  } finally { await m.done(); }
});

test("the test button never pings: it asks for a test and nothing else", async () => {
  reset();
  const m = await mount();
  try {
    answer = { status: 200, body: { post: post("sent", { kind: "test" }) } };
    await act(async () => { button(m.el, "Test, no ping").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/announce", method: "POST", body: { action: "test" } }]);
    assert.ok(notes.includes("Test posted."), JSON.stringify(notes));
  } finally { await m.done(); }
});

test("the everyday controls are not here: no message box, no Post, no posts list; one line says they are in the Stream tab", async () => {
  reset();
  const m = await mount();
  try {
    assert.equal(m.el.querySelectorAll("textarea").length, 0);
    assert.equal(button(m.el, "Post"), undefined);
    assert.equal(m.el.querySelectorAll("[data-announce-post]").length, 0);
    assert.match(text(m.el.querySelector("[data-announce-elsewhere]")), /Stream tab/);
  } finally { await m.done(); }
});

test("Open the Stream tab: a host that takes it opens the tab and the Admin window steps aside; none says where the tab is", async () => {
  reset();
  let left = 0;
  const m = await mount({ onLeave: () => { left += 1; } });
  const host = (e: Event) => { e.preventDefault(); };
  try {
    dom.window.addEventListener("bb:open-stream-tab", host);
    await act(async () => { button(m.el, "Open the Stream tab").click(); });
    assert.equal(left, 1);
    dom.window.removeEventListener("bb:open-stream-tab", host);
    await act(async () => { button(m.el, "Open the Stream tab").click(); });
    assert.equal(left, 1, "nobody took it: the window stays");
    assert.match(notes.at(-1) ?? "", /Stream tab/);
  } finally { dom.window.removeEventListener("bb:open-stream-tab", host); await m.done(); }
});

// ── Post as (task 48): the admin's own account by default, one press, no token typed ──────────
const YOU = { userId: "@casey:site.test", name: "Casey" };
const asMe = (extra: Record<string, unknown> = {}) => ({ postAs: { mode: "me", env: null, me: null, account: null, you: YOU, available: "ok", ...extra } });
const radio = (el: Element, value: string) => el.querySelector(`input[type="radio"][value="${value}"]`) as HTMLInputElement;

test("Post as: two choices, Me (your name) by default; choosing one saves announce.as and asks the page to refresh its cards", async () => {
  reset(asMe());
  let changed = 0;
  const m = await mount({ onChanged: () => { changed += 1; } });
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.match(text(box), /Me \(Casey\)/);
    assert.match(text(box), /A separate account/);
    assert.ok(radio(box, "me").checked && !radio(box, "account").checked);
    await act(async () => { radio(box, "account").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/instance/announce.as", method: "PUT", body: { value: "account" } }]);
    assert.equal(changed, 1, "the account card below shows or hides with it");
  } finally { await m.done(); }
});

test("Use my account: ONE press, nothing typed — the request names no account (the server takes the caller's)", async () => {
  reset(asMe());
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.equal(box.querySelectorAll("input:not([type=radio]), textarea").length, 0, "nothing to type or paste");
    answer = { status: 200, body: { ok: true, userId: YOU.userId, since: "2026-11-10T12:00:00Z" } };
    await act(async () => { button(m.el, "Use my account").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/announce", method: "POST", body: { action: "useMe" } }]);
    assert.equal(notes.at(-1), "Posting as you.");
    assert.doesNotMatch(text(box), /Announcements \(|One press, nothing to copy/, "no explainer under the choice (task 103)");
  } finally { await m.done(); }
});

test("enrolled: whose account and since when, Stop using my account ends it; the separate-account power words are not shown", async () => {
  reset({ ...asMe({ me: { userId: YOU.userId, name: "Casey", since: "2026-11-10T12:00:00Z" } }),
    check: { status: "ok", detail: "posts in Alerts as Casey (@casey:site.test, power 100); the go-live post is on, the ping on", fix: "…" } });
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.match(text(box), /Posting as you, Casey \(@casey:site\.test\), since /);
    answer = { status: 200, body: { ok: true } };
    await act(async () => { button(m.el, "Stop using my account").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/announce", method: "POST", body: { action: "stopMe" } }]);
    assert.doesNotMatch(text(m.el), /power 40|power 50/, "the separate account's power guidance is not on the Me path");
    assert.ok(button(m.el, "Test, no ping"), "vacuity: the whole page was read");
    // The one line kept: the site's own sign-in outlives a password change (task 103).
    assert.equal(text(box.querySelector("[data-announce-session]")), "Changing the password does not end this sign-in: Stop using my account does.");
  } finally { await m.done(); }
});

test("another admin is enrolled: it says whose, and Use my account asks before replacing it", async () => {
  reset(asMe({ me: { userId: "@ana:site.test", name: "Ana", since: "2026-11-10T12:00:00Z" } }));
  const m = await mount();
  try {
    assert.match(text(m.el.querySelector("[data-announce-post-as]")), /Posting as Ana \(@ana:site\.test\), since /);
    confirmed = false;
    await act(async () => { button(m.el, "Use my account instead").click(); });
    await settle();
    assert.deepEqual(posts(), [], "asked, and declined: nothing sent");
  } finally { await m.done(); }
});

test("MAS does not let the site make sessions: one plain line, the button disabled, the separate account still offered", async () => {
  reset(asMe({ available: "not_allowed" }));
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.match(text(box), /This server can.t post as you: choose A separate account\./);
    assert.ok(button(m.el, "Use my account").disabled);
    assert.ok(!radio(box, "account").disabled);
  } finally { await m.done(); }
});

test("a server variable sets Post as: the choice is shown, not changeable here", async () => {
  reset(asMe({ env: "ANNOUNCE_AS" }));
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.ok(radio(box, "me").disabled && radio(box, "account").disabled);
    // Locked by the server: the lock, not the variable's name or "change it there" (task 103).
    assert.ok(box.querySelector("[data-announce-locked] [data-locked-mark]"), "the lock mark");
    assert.doesNotMatch(text(box), /ANNOUNCE_AS|change it there/);
  } finally { await m.done(); }
});

test("the room picker puts the rooms your account can post in first, under their own heading", async () => {
  reset({ ...asMe({ me: { userId: YOU.userId, name: "Casey", since: "2026-11-10T12:00:00Z" } }), rooms: [{ ...ROOMS[1], canPost: true }, { ...ROOMS[0], canPost: false }] });
  const m = await mount();
  try {
    const select = m.el.querySelector('select[aria-label="Announcements room"]') as HTMLSelectElement;
    const groups = [...select.querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]);
    assert.deepEqual(groups, [["You can post here", ["General"]], ["Other rooms", ["Alerts"]]]);
  } finally { await m.done(); }
});

test("another admin's own account is in use: no Join, no Test, the room not changeable here — one plain line says whose and why", async () => {
  reset(asMe({ me: { userId: "@ana:site.test", name: "Ana", since: "2026-11-10T12:00:00Z" }, only: { post: "Announcements post as Ana. Only Ana can post one by hand; choose A separate account to share this.", change: "Announcements post as Ana. Only Ana can change the go-live message, the ping or the room; choose A separate account to share this." } }));
  const m = await mount();
  try {
    assert.equal(button(m.el, "Join"), undefined);
    assert.equal(button(m.el, "Test, no ping"), undefined);
    assert.ok(button(m.el, "Save room").disabled);
    assert.ok((m.el.querySelector('select[aria-label="Announcements room"]') as HTMLSelectElement).disabled);
    assert.equal(text(m.el.querySelector("[data-announce-only-post]")), "Announcements post as Ana. Only Ana can post one by hand; choose A separate account to share this.");
    assert.equal(text(m.el.querySelector("[data-announce-only]")), "Announcements post as Ana. Only Ana can change the go-live message, the ping or the room; choose A separate account to share this.");
    assert.ok(button(m.el, "Check"), "Check still reads");
  } finally { await m.done(); }
});

test("from A separate account, picking Me writes nothing: Use my account is what switches (and leaving Me with a kept session asks first)", async () => {
  reset({ postAs: { mode: "account", env: null, me: null, account: "@ann:site.test", you: YOU, available: "ok", only: null } });
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    await act(async () => { radio(box, "me").click(); });
    await settle();
    assert.deepEqual(posts(), [], "no edit of announce.as to me");
    answer = { status: 200, body: { ok: true, userId: YOU.userId, since: "2026-11-10T12:00:00Z" } };
    await act(async () => { button(m.el, "Use my account").click(); });
    await settle();
    assert.deepEqual(posts(), [{ url: "/api/admin/announce", method: "POST", body: { action: "useMe" } }]);
  } finally { await m.done(); }
  reset(asMe({ me: { userId: "@ana:site.test", name: "Ana", since: "2026-11-10T12:00:00Z" } }));
  const m2 = await mount();
  try {
    confirmed = false;
    await act(async () => { radio(m2.el.querySelector("[data-announce-post-as]")!, "account").click(); });
    await settle();
    assert.deepEqual(posts(), [], "asked, declined: Ana's session is not ended");
  } finally { await m2.done(); }
});

test("posting as you: a plain line for each placeholder your go-live post leaves out, and why; none when nothing is left out", async () => {
  const title = "The stream title on Twitch was last set by Bo in Stream info, so it is left out of posts under your account. Send a title from Stream info on that account to include one.";
  const name = "The streamer's name was last saved by Bo, so posts under your account say \"Site\" in its place. Save it again from that account (Site › General › Streamer) to use it.";
  reset({ ...asMe({ me: { userId: YOU.userId, name: "Casey", since: "2026-11-10T12:00:00Z" } }),
    words: { leftOut: [{ placeholder: "title", line: title }, { placeholder: "streamer", line: name }], typedTitleCounts: true } });
  const m = await mount();
  try {
    const box = m.el.querySelector("[data-announce-post-as]")!;
    assert.equal(text(box.querySelector('[data-announce-left-out="title"]')), title);
    assert.equal(text(box.querySelector('[data-announce-left-out="streamer"]')), name);
  } finally { await m.done(); }
  reset({ ...asMe({ me: { userId: YOU.userId, name: "Casey", since: "2026-11-10T12:00:00Z" } }), words: { leftOut: [], typedTitleCounts: true } });
  const m2 = await mount();
  try {
    assert.ok(m2.el.querySelector("[data-announce-left-out]") === null, "nothing left out: no line");
    assert.match(text(m2.el.querySelector("[data-announce-me]")), /Posting as you/, "vacuity: the enrolled card was drawn");
  } finally { await m2.done(); }
});
