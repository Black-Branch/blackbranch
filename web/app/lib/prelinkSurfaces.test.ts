// What a person linked by sign-in only (no posting token yet) sees and can do, everywhere the site
// asks a link to post or act (signinPrelink.ts):
//   • Linked accounts: the platform shows as linked, its connect button is the posting step
//     ("Allow sending to Twitch"); Discord shows as linked with nothing to allow; a refused
//     pre-link is one calm line;
//   • the Send-to menu: never a destination, offered as its posting step;
//   • chat: left out of "all"; a pick of it is refused in words BEFORE anything posts;
//   • the Stream info card's gate: "needs the posting step", no other row picked.
// Run: node --test app/lib/prelinkSurfaces.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments } from "./testSource.ts";
import { linkGate } from "./streamInfo.ts";
import { allowSendingLabel, prelinkNoteWords, postingStepWords } from "./prelinkCopy.ts";

(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const { createRoot } = await import("react-dom/client");
const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const doc = () => dom.window.document;

function mount(el: React.ReactElement) {
  const host = doc().createElement("div");
  doc().body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(el));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

test("the Stream info gate: an identity link needs the posting step; another row is never used", () => {
  const id = { accountId: "41", scope: null, refreshFailed: false, identityOnly: true };
  const gate = linkGate("twitch", "Twitch", [id], "41");
  assert.equal("status" in gate && gate.status, "reconnect");
  assert.match("why" in gate ? gate.why : "", /^Needs the posting step: the Twitch account was linked by signing in with it/);
  // A connected link of the channel still passes; an identity link of ANOTHER account is not taken.
  const connected = { accountId: "41", scope: "channel:manage:broadcast", refreshFailed: false };
  assert.deepEqual(linkGate("twitch", "Twitch", [connected], "41"), connected);
  assert.equal("status" in linkGate("twitch", "Twitch", [{ ...id, accountId: "99" }], "41") ? "link" : "used", "link");
});

test("Linked accounts: identity link, the posting step, Discord, and the calm refusal lines", async () => {
  const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
  // The panel reads the OAuth return's query; outside the app router it gets an empty one.
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const m = mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(AccountLinkPanel, {
    linked: [
      { platform: "twitch", displayName: "AliceTV", linkedAt: "2026-11-09T12:00:00Z", missingScopes: ["chat:read"], identityOnly: true },
      { platform: "discord", displayName: "alice_d", linkedAt: "2026-11-09T12:00:00Z", missingScopes: [], identityOnly: true },
    ],
    configuredPlatforms: ["twitch", "kick"],
    prelinkNotes: [{ platform: "kick", kind: "held_elsewhere" }],
    identityJoins: true,
  })));
  const text = m.host.textContent ?? "";
  const buttons = [...m.host.querySelectorAll("button")].map((b) => b.textContent ?? "");
  assert.ok(buttons.includes("Allow sending to Twitch"), `no posting step for Twitch: ${buttons.join(" | ")}`);
  assert.ok(!buttons.includes("Update permissions"), "an identity link was offered as a stale-permissions relink");
  assert.ok(!buttons.some((b) => /Allow sending to Discord/.test(b)), "Discord has nothing to post to");
  assert.match(text, /AliceTV · linked by signing in with Twitch/);
  // A Discord link (by sign-in or by hand: the same row) says what it joins, not how it was made (ADR 0158).
  assert.match(text, /Discord.*alice_d · linked /, "the Discord link is not shown");
  // showLinks not given = off: the row says so for THIS person, and what turns it on (task 70 round 4).
  assert.equal(m.host.querySelector("[data-identity-meaning]")?.textContent, "Shows your Discord name");
  assert.doesNotMatch(text, /linked by signing in with Discord/);
  assert.equal(buttons.filter((b) => b === "Unlink").length, 2, "an identity link cannot be unlinked");
  assert.match(text, /This Kick account is linked to another account here\./);
  assert.ok(buttons.includes("Link Kick"), "a refusal line took the person's own Link button away");
  m.unmount();
});

test("discord_look_row_is_true_for_this_person: on and known → 'right now'; on, not met yet → 'once you have posted'; and it follows the switch at once", async () => {
  const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const linked = [{ platform: "discord", displayName: "alice_d", linkedAt: "2026-11-09T12:00:00Z", missingScopes: [], identityOnly: true }];
  const render = (showLinks: boolean, discordPuppetKnown: boolean) => mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never },
    React.createElement(AccountLinkPanel, { linked, configuredPlatforms: ["discord"], identityJoins: true, showLinks, discordPuppetKnown })));
  const on = render(true, true);
  assert.equal(on.host.querySelector("[data-identity-meaning]")?.textContent, "Shows as you");
  on.unmount();
  const waiting = render(true, false);
  assert.equal(waiting.host.querySelector("[data-identity-meaning]")?.textContent, "Waiting for your first post");
  waiting.unmount();
  // Switch off → the row says so; switched on from the panel → the row says "right now" without a reload.
  (globalThis as unknown as { fetch: unknown }).fetch = async () => Response.json({ ok: true, showLinks: true });
  const off = render(false, true);
  assert.equal(off.host.querySelector("[data-identity-meaning]")?.textContent, "Shows your Discord name");
  const sw = off.host.querySelector("[role=switch], button[aria-pressed], button[aria-checked]") as HTMLButtonElement | null;
  assert.ok(sw, "no switch on the panel");
  await act(async () => { sw!.click(); await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(off.host.querySelector("[data-identity-meaning]")?.textContent, "Shows as you");
  off.unmount();
});

test("discord_turn_it_on: with the switch off the Discord row offers 'Show my linked platforms', which flips the SAME switch through its own write and the label follows at once; with it on, no button", async () => {
  const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const linked = [{ platform: "discord", displayName: "alice_d", linkedAt: "2026-11-09T12:00:00Z", missingScopes: [], identityOnly: true }];
  const calls: { url: string; method?: string; body?: string }[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
    return Response.json({ ok: true, showLinks: true });
  };
  for (const [known, after] of [[true, "Shows as you"], [false, "Waiting for your first post"]] as const) {
    calls.length = 0;
    const m = mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never },
      React.createElement(AccountLinkPanel, { linked, configuredPlatforms: ["discord"], identityJoins: true, showLinks: false, discordPuppetKnown: known })));
    const meaning = () => m.host.querySelector("[data-identity-meaning]")?.textContent ?? "";
    assert.equal(meaning(), "Shows your Discord name");
    // The button is named for what it does (it shows every linked platform), so no line explains it.
    assert.doesNotMatch(m.host.textContent ?? "", /This also shows your other linked platforms/);
    const btn = m.host.querySelector("[data-discord-show-links]") as HTMLButtonElement;
    assert.equal(btn?.textContent, "Show my linked platforms");
    await act(async () => { btn.click(); await new Promise((r) => setTimeout(r, 0)); });
    // The existing switch's own write: the same route, method and body as the switch at the top.
    assert.deepEqual(calls, [{ url: "/api/account-links", method: "PATCH", body: JSON.stringify({ showLinks: true }) }]);
    assert.equal(meaning(), after);
    assert.ok(m.host.querySelector("[data-discord-show-links]") === null, "the button outlived the switch it turned on");
    assert.equal((m.host.querySelector("[role=switch]") as HTMLElement).getAttribute("aria-checked"), "true", "the switch at the top did not follow");
    m.unmount();
  }
});

test("no_promise_without_a_door: where the bridge's accounts cannot be read, a Discord row from a sign-in promises nothing (task 70 F4)", async () => {
  const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const m = mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(AccountLinkPanel, {
    linked: [{ platform: "discord", displayName: "alice_d", linkedAt: "2026-11-09T12:00:00Z", missingScopes: [], identityOnly: true }],
    configuredPlatforms: [],
  })));
  const text = m.host.textContent ?? "";
  assert.match(text, /alice_d · linked by signing in with Discord/);
  assert.doesNotMatch(text, /show as you|Shows as you|Shows your Discord name|a ban covers both/);
  assert.ok(m.host.querySelector("[data-identity-meaning]") === null);
  m.unmount();
});

test("Linked accounts: Link Discord where the site has the Discord application; the refusals in plain words", async () => {
  const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
  const render = (q: string) => mount(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(q) as never },
    React.createElement(AccountLinkPanel, { linked: [], configuredPlatforms: ["twitch", "discord"] })));
  const a = render("");
  assert.ok([...a.host.querySelectorAll("button")].some((b) => b.textContent === "Link Discord"), "no Link Discord");
  a.unmount();
  const held = render("error=already_linked&platform=discord");
  assert.match(held.host.textContent ?? "", /That Discord account is linked to another account here, so nothing was changed\. Unlink it there first\./);
  held.unmount();
  const other = render("error=other_account_here&platform=discord");
  assert.match(other.host.textContent ?? "", /Your account here is already linked to a different Discord account, so nothing was changed\. Unlink that one first\./);
  other.unmount();
});

test("the Send-to menu offers an identity link's posting step, never the platform as a destination", async () => {
  const { SendToButton } = await import("../components/SendToButton.tsx");
  const allowed: string[] = [];
  const m = mount(React.createElement(SendToButton, {
    destCycle: [null], forcedDest: null, onPick: () => {}, onDisarm: () => {},
    postingStep: ["twitch"], onAllow: (p: string) => { allowed.push(p); },
  }));
  const btn = m.host.querySelector("button.chat-sendto-btn") as HTMLButtonElement;
  assert.ok(btn, "with only an identity link the menu is not reachable");
  act(() => { btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  const radios = [...doc().querySelectorAll('[role="menuitemradio"]')].map((b) => b.textContent ?? "");
  assert.ok(!radios.some((r) => /Twitch/.test(r)), "an identity link was offered as a destination");
  const allow = [...doc().querySelectorAll('[role="menuitem"]')].find((b) => /Allow sending to Twitch/.test(b.textContent ?? "")) as HTMLButtonElement;
  assert.ok(allow, "no posting step in the menu");
  act(() => { allow.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  assert.deepEqual(allowed, ["twitch"]);
  m.unmount();
  // Without a handler there is nothing to offer: the button stays hidden as before.
  const none = mount(React.createElement(SendToButton, { destCycle: [null], forcedDest: null, onPick: () => {}, onDisarm: () => {}, postingStep: ["twitch"] }));
  assert.ok(none.host.querySelector("button.chat-sendto-btn") === null);
  none.unmount();
});

test("the words are one set", () => {
  assert.equal(allowSendingLabel("Twitch"), "Allow sending to Twitch");
  assert.equal(prelinkNoteWords("held_elsewhere", "Twitch"), "This Twitch account is linked to another account here.");
  assert.match(prelinkNoteWords("other_account_here", "Twitch"), /different Twitch account .* nothing was changed/);
  assert.match(postingStepWords("Twitch"), /^Allow sending to Twitch first/);
});

test("chat send: identity links are left out of every platform path, and a pick of one is refused before anything posts", () => {
  const route = stripComments(src("../api/chat/send/route.ts"));
  const all = route.indexOf("forced_destination === \"all\" && !isReply");
  const allQuery = route.indexOf("AND NOT ${IDENTITY_ONLY_SQL}`", all);
  const allSend = route.indexOf("sendToPlatform(", all);
  assert.ok(all > 0 && allQuery > all && allSend > allQuery, "the fan-out's linked list is not the posting predicate");
  const reply = route.indexOf("replyLinked = rl.length > 0;");
  assert.ok(route.lastIndexOf("NOT ${IDENTITY_ONLY_SQL} LIMIT 1", reply) > all, "a reply could route to an identity link");
  const refuse = route.indexOf(`step: "posting"`);
  const nativePost = route.indexOf("streamApiFetch(`/chat/native`", reply);
  assert.ok(refuse > reply && nativePost > refuse, "the posting-step refusal does not come before the single-target site line");
  const hook = stripComments(src("./useSendChatMessage.ts"));
  assert.match(hook, /if \(d\.step === "posting"\) throw new Error\(postingStepWords\(label\)\);/);
  const dest = stripComments(src("./useSendDestination.ts"));
  assert.match(dest, /d\.accounts\.filter\(a => a\.identityOnly !== true\)\.map\(a => a\.platform\)\.filter\(canCrossPost\)/, "the menu's destinations include identity links");
  // End anchor: the whole route was read.
  assert.match(route, /export async function POST[\s\S]*\n\}\s*$/);
});

test("the posting step through the connect flow: a different account is refused and its grant revoked", () => {
  const cb = stripComments(src("../api/auth/link/[platform]/callback/route.ts"));
  const claim = cb.indexOf("await claimPlatformAccount(pool,");
  const other = cb.indexOf(`claim.reason === "other_account_here"`);
  const revoke = cb.indexOf("await revokePlatformGrant(platform, { access: tokens.access_token, refresh: tokens.refresh_token });", other);
  const bounce = cb.indexOf(`errRedirect(platform, "other_account_here")`);
  const success = cb.indexOf("?linked=${platform}");
  assert.ok(claim > 0 && other > claim && revoke > other && bounce > revoke && success > bounce);
  assert.match(cb, /\?linked=\$\{platform\}[\s\S]*\);\s*\}\s*$/, "END of the callback not read");
});

test("mod actions: the streamer's sign-in-only link needs the posting step; no token is asked for, no other row used", async () => {
  const { createTokenPicker } = await import("./platformMod/tokenPick.ts");
  const asked: string[] = [];
  const row = (accountId: string, over: Record<string, unknown> = {}) => ({ accountId, scope: null, refreshFailed: false, linkedAt: 1, ...over });
  const pick = createTokenPicker({
    links: async (mx) => mx === "@streamer:site.test"
      ? [row("41", { identityOnly: true }), row("99", { scope: "moderator:manage:banned_users" })]
      : [row("7", { identityOnly: true })],
    token: async (_m, _p, id) => { asked.push(id); return "tok"; },
    streamer: () => "@streamer:site.test",
    channel: () => "41",
  });
  assert.deepEqual(await pick.capable("@mod:site.test", "twitch", "moderator:manage:banned_users"), { refused: "needs_posting_step" });
  assert.deepEqual(asked, [], "a token was asked for an identity link, or another of the streamer's rows was used");
  assert.equal(await pick.capability("@mod:site.test", "twitch", "moderator:manage:banned_users"), null);
  const words = stripComments(src("./modPropagation.ts"));
  assert.match(words, /if \(r\.detail === "needs_posting_step"\) return "needs the posting step";/);
});
