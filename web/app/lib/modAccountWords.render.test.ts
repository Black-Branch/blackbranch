// Task 104 (the words diet, follow-up B): the Mod Panel's sections and the account pages, MOUNTED.
// What a paragraph covered for is now a label, a row or a short item; the one consequence a person
// would otherwise lose something over stays as one line. Each case pins both: the paragraph gone,
// and what replaced it there.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/modAccountWords.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";
const { createRoot } = await import("react-dom/client");
const { default: ForumMirrorPause } = await import("../features/moderation/sections/ForumMirrorPause.tsx");
const { default: PaymentsSection } = await import("../features/moderation/sections/PaymentsSection.tsx");
const { default: DisplaySection } = await import("../features/moderation/sections/DisplaySection.tsx");
const { default: DeleteAccount } = await import("../components/DeleteAccount.tsx");
const { default: PrivacySettings } = await import("../components/PrivacySettings.tsx");
const { default: PurgeSection } = await import("../features/moderation/sections/PurgeSection.tsx");
const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");

let replies: Record<string, unknown> = {};
globalThis.fetch = (async (url: string) => {
  const path = String(url).split("?")[0]!;
  const body = replies[path];
  return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { host, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}
const labels = (host: Element) => [...host.querySelectorAll("[data-state-label]")].map((e) => e.textContent);

test("forum mirror pause: running is a label beside the button, no paragraph", async () => {
  replies = { "/api/mod/forum-mirror": { enabled: true, paused: false, pausedAt: null, pausedBy: null } };
  const m = await mount(React.createElement(ForumMirrorPause, { note: () => {} }));
  const t = m.host.textContent ?? "";
  assert.ok(labels(m.host).includes("Running"));
  assert.match(t, /Pause the mirror/);
  assert.doesNotMatch(t, /During a raid, pause it|goes out gradually/);
  assert.ok(m.host.querySelector("[data-resume-consequence]") === null, "the consequence is shown only while paused");
  await m.done();
});

test("forum mirror pause: paused says who and when as a label, and the one consequence before Resume", async () => {
  replies = { "/api/mod/forum-mirror": { enabled: true, paused: true, pausedAt: new Date(Date.now() - 600_000).toISOString(), pausedBy: "@quinn:site.test" } };
  const m = await mount(React.createElement(ForumMirrorPause, { note: () => {} }));
  assert.ok(labels(m.host).some((l) => /^Paused 10m ago by quinn$/.test(l ?? "")), labels(m.host).join(" | "));
  assert.equal(m.host.querySelector("[data-resume-consequence]")?.textContent, "Resume sends what was held, each post checked again; posts held over a day are dropped.");
  assert.match(m.host.textContent ?? "", /Resume the mirror/);
  await m.done();
});

test("payment history: a payment owed to the support bar carries its state as a label; only a refused one asks for a hand", async () => {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  replies = { "/api/mod/payments": { rows: [], nextBefore: null, last30: null, owed: [
    { spendId: "sp_1", amountCents: 500, currency: "usd", kind: "donation", since, state: "waiting", lastOutcome: "undelivered" },
    { spendId: "sp_2", amountCents: 300, currency: "usd", kind: "sub", since, state: "refused", lastOutcome: null },
    { spendId: "sp_3", amountCents: 300, currency: "usd", kind: "gift", since, state: "refused", lastOutcome: "refused_422" },
  ] } };
  const m = await mount(React.createElement(PaymentsSection, {}));
  const t = m.host.textContent ?? "";
  assert.match(t, /Owed to the support bar: 3/);
  // Task 108: a refused one says what the stream server answered, and its hand is two buttons.
  assert.deepEqual(labels(m.host), ["Retrying: stream server unreachable", "Refused", "Refused (422)"]);
  const actions = [...m.host.querySelectorAll("[data-owed-actions]")];
  assert.equal(actions.length, 2, "only the refused rows have actions");
  for (const a of actions) assert.deepEqual([...a.querySelectorAll("button")].map((b) => b.textContent), ["Send again", "Settled by hand"]);
  assert.equal(actions[0]!.textContent, "Send againSettled by hand", "the two labels and nothing else");
  assert.doesNotMatch(t, /the site keeps trying|recorded but not on the support bar/);
  assert.match(t, /No payments yet\./);
  assert.doesNotMatch(t, /Every payment you receive/);
  await m.done();
});

test("payment history: Settled by hand posts the action; a credit that already moved on says where it stands", async () => {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const posts: unknown[] = [];
  let owed: unknown[] = [{ spendId: "sp_9", amountCents: 500, currency: "usd", kind: "donation", since, state: "refused", lastOutcome: "refused_400" }];
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/mod/payments/owed") {
      posts.push(JSON.parse(String(init?.body)));
      owed = []; // another admin's Send again delivered it a moment before
      return new Response(JSON.stringify({ ok: false, now: "delivered" }), { status: 409, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ rows: [], nextBefore: null, last30: null, owed }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    const m = await mount(React.createElement(PaymentsSection, {}));
    const buttons = () => [...m.host.querySelectorAll("[data-owed-actions] button")] as HTMLButtonElement[];
    const settle = buttons().find((b) => b.textContent === "Settled by hand");
    assert.ok(settle, "the button");
    await act(async () => { settle!.click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    // It cannot be undone: the first press only asks (fix round, lead 7), labels only.
    assert.deepEqual(posts, [], "the first press alone changes nothing");
    assert.deepEqual(buttons().map((b) => b.textContent), ["Confirm — settled by hand", "Cancel"]);
    assert.ok(buttons()[0] === dom.window.document.activeElement, "the keyboard is on the confirm");
    await act(async () => { buttons()[1]!.click(); });
    assert.deepEqual(buttons().map((b) => b.textContent), ["Send again", "Settled by hand"], "Cancel puts the two back");
    assert.deepEqual(posts, []);
    await act(async () => { buttons()[1]!.click(); });
    await act(async () => { buttons()[0]!.click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual(posts, [{ spendId: "sp_9", action: "settle" }]);
    assert.deepEqual(labels(m.host), ["Delivered"], "told what is true now");
    assert.equal(m.host.querySelector("[data-owed-actions]"), null, "no actions on a credit that is not refused");
    await m.done();
  } finally { globalThis.fetch = before; }
});

test("display: one row, a switch named for what it shows, no note about whose view it is", async () => {
  const m = await mount(React.createElement(DisplaySection));
  const sw = m.host.querySelector("[role=switch]");
  assert.ok(sw, "the switch");
  assert.equal(sw!.getAttribute("aria-label"), "Show deleted messages");
  assert.doesNotMatch(m.host.textContent ?? "", /your view only|struck out/);
  await m.done();
});

test("privacy: the memory switch is a row; switching off's consequence is the one line; no paragraph", async () => {
  replies = { "/api/me/memory": { remember: true } };
  const m = await mount(React.createElement(PrivacySettings));
  const t = m.host.textContent ?? "";
  assert.equal(m.host.querySelector("[role=switch]")?.getAttribute("aria-label"), "Let the bot remember my messages");
  assert.equal(m.host.querySelector("[data-memory-off-deletes]")?.textContent, "Off deletes what it remembers about you.");
  assert.doesNotMatch(t, /to recall later and to get to know you|that is not memory/);
  await m.done();
});

test("delete my account: one consequence line, then two short lists; the community account in the right one", async () => {
  replies = { "/api/me/delete-account": { accountName: "casey", signedInAt: null, fresh: true, activeSubscription: false, banned: false, openCases: { mark: false, held: false, report: false }, matrixErase: "automatic" } };
  const m = await mount(React.createElement(DeleteAccount));
  const open = [...m.host.querySelectorAll("button")].find((b) => b.textContent === "Delete my account…")!;
  await act(async () => { open.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const t = m.host.textContent ?? "";
  assert.match(t, /This happens at once and cannot be undone\./);
  const lists = [...m.host.querySelectorAll("ul")].map((u) => [...u.querySelectorAll("li")].map((li) => li.textContent ?? ""));
  assert.equal(lists.length, 2, "Deleted and Kept");
  // One line each, not a paragraph (fix 1: truth beats brevity, so the cap is a line, not six words).
  for (const item of lists.flat()) assert.ok(item.split(/\s+/).length <= 16, `one line, not a paragraph: ${item}`);
  assert.ok(lists[0]!.includes("Your community account"), "erased here: in Deleted");
  assert.ok(lists[1]!.includes("Moderation records; an active ban stays, with its linked platform accounts"), "a ban survives the deletion, with its linked accounts: said in Kept");
  assert.ok(lists[0]!.includes("Linked platform accounts (kept with an active ban)"));
  assert.ok(lists[1]!.some((i) => /post titles and others' replies on Discord/.test(i)), "the titles that stay on Discord");
  assert.doesNotMatch(t, /deactivated and erased too|the lines stay as “deleted” so conversations/);
  // The form and its typed-name confirm are unchanged.
  assert.ok(m.host.querySelector('input[aria-label="Your account name"]'));
  await m.done();
});

test("delete my account: an account on another server is in Kept, never in Deleted", async () => {
  replies = { "/api/me/delete-account": { accountName: "casey", signedInAt: null, fresh: true, activeSubscription: false, banned: false, openCases: { mark: false, held: false, report: false }, matrixErase: "elsewhere" } };
  const m = await mount(React.createElement(DeleteAccount));
  const open = [...m.host.querySelectorAll("button")].find((b) => b.textContent === "Delete my account…")!;
  await act(async () => { open.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const lists = [...m.host.querySelectorAll("ul")].map((u) => [...u.querySelectorAll("li")].map((li) => li.textContent ?? ""));
  assert.ok(!lists[0]!.some((i) => /community account/.test(i)));
  assert.ok(lists[1]!.includes("Your account on another server"));
  await m.done();
});

test("purge: the confirm step says it also times the person out on Twitch for a second; nothing before it is pressed (task 104 fix 1)", async () => {
  replies = {};
  const m = await mount(React.createElement(PurgeSection, { note: () => {}, initialTarget: "viewer-x" }));
  assert.ok(m.host.querySelector("[data-purge-twitch]") === null, "no line before the first press");
  const purge = [...m.host.querySelectorAll("button")].find((b) => b.textContent === "Purge")!;
  await act(async () => { purge.click(); });
  assert.ok([...m.host.querySelectorAll("button")].some((b) => b.textContent === "Confirm purge?"), "armed, nothing sent yet");
  assert.equal(m.host.querySelector("[data-purge-twitch]")?.textContent, "On Twitch, a purge is a 1-second timeout.");
  await m.done();
});

// Linked accounts (task 104 fix 1): the posting line is a consent line, true in every state and
// readable before the first link, naming the way out; who else sees a link is said once.
type Linked = { platform: string; displayName: string; linkedAt: string; missingScopes: string[]; identityOnly?: boolean; expired?: boolean };
const panel = (linked: Linked[], configuredPlatforms: string[]) => mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never },
  React.createElement(AccountLinkPanel, { linked, configuredPlatforms, identityJoins: true })));
const at = "2026-11-09T12:00:00Z";

test("linked accounts, nothing linked: the posting line says what linking does, before the first link, and the way out", async () => {
  const m = await panel([], ["twitch", "kick", "discord"]);
  assert.equal(m.host.querySelector("[data-posting-line]")?.textContent, "Linking Twitch or Kick also posts your messages there, under your name, unless you pick another place with Send to in the chat box.");
  assert.equal(m.host.querySelector("[data-mods-see-links]")?.textContent, "Moderators can see which accounts are linked.");
  await m.done();
});

test("linked accounts, only a sign-in link that never posts (Discord): no posting line; the moderators line stays", async () => {
  const m = await panel([{ platform: "discord", displayName: "d", linkedAt: at, missingScopes: [], identityOnly: true }], ["discord"]);
  assert.ok(m.host.querySelector("[data-posting-line]") === null, "nothing here posts anywhere");
  assert.ok(m.host.querySelector("[data-mods-see-links]"));
  await m.done();
});

test("linked accounts, a cross-posting platform linked: the line names it, under the person's name, and Send to", async () => {
  const m = await panel([{ platform: "twitch", displayName: "t", linkedAt: at, missingScopes: [] }], ["twitch", "kick"]);
  assert.equal(m.host.querySelector("[data-posting-line]")?.textContent, "Your messages here also post to Twitch, under your name there, unless you pick another place with Send to in the chat box.");
  await m.done();
});

test("linked accounts: 'Disconnected' always has its Reconnect beside it; a sign-in-only link never shows it", async () => {
  const a = await panel([{ platform: "twitch", displayName: "t", linkedAt: at, missingScopes: [], expired: true }], ["twitch"]);
  assert.ok([...a.host.querySelectorAll("[data-state-label]")].some((e) => e.textContent === "Disconnected"));
  assert.ok([...a.host.querySelectorAll("button")].some((b) => b.textContent === "Reconnect Twitch"));
  // A link the platform disconnected posts nothing until it is reconnected: the line must not say it does.
  assert.equal(a.host.querySelector("[data-posting-line]")?.textContent, "Linking Twitch also posts your messages there, under your name, unless you pick another place with Send to in the chat box.");
  await a.done();
  const b = await panel([{ platform: "discord", displayName: "d", linkedAt: at, missingScopes: [], identityOnly: true, expired: true }], ["discord"]);
  assert.ok(![...b.host.querySelectorAll("[data-state-label]")].some((e) => e.textContent === "Disconnected"), "no Reconnect there, so no Disconnected");
  await b.done();
});
