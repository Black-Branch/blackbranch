// POST /api/chat/send and who sends a line's Twitch copy, RUN: the real route, the real platform
// senders (platformChat.ts) and the real decision (twitchSend.ts), with the database, sign-in,
// stream-api, the stored links and the network stubbed at their seams. Twitch hides a viewer's copy
// when it comes from the site's server address, so a composer that says it can send the copy and a
// link holding only chat scopes get the request back instead of the server making it; a moderator's
// or the streamer's link, an old tab and a link with no token are sent by the server as before.
// stream-api's side of the arm (the echo taken once and recorded with Twitch's id) is
// stream-api/held-copy.test.js.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/chat/send/twitchHandOff.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";
import { twitchChatHeaders } from "../../../lib/twitchCopy.ts";

// The Twitch app is configured (made-up credentials), so platformOAuth.ts gives the real viewer scope set.
process.env.TWITCH_OAUTH_CLIENT_ID = "client-made-up";
process.env.TWITCH_OAUTH_CLIENT_SECRET = "secret-made-up";

const ME = "@robin:site.test";
const CHAT_ONLY = "chat:read user:read:email user:write:chat";
const MOD = "chat:read moderator:manage:banned_users moderator:manage:chat_messages user:read:email user:write:chat";
type Call = { url: string; headers: Record<string, string>; body: unknown };
const S = {
  scope: CHAT_ONLY as string | null,
  token: "tok-made-up" as string | null,
  linked: ["twitch"] as string[],
  locked: false,
  stored: new Map<string, number>(),
  nextId: 500,
  native: [] as Record<string, unknown>[],
  arms: [] as Record<string, unknown>[],
  copies: [] as unknown[],
  helix: [] as Call[],
  live: true,
  /** stream-api refuses the arm for this copy text (the moment the "a copy is coming" call fails). */
  refuseArm: null as string | null,
};
(globalThis as unknown as { __handOff: typeof S }).__handOff = S;
const G = "globalThis.__handOff";

// stream-api, as the route reaches it ("@/…") and as the held-copy arm does (heldCopyArm.ts, relative).
const STREAM_API = `export async function streamApiFetch(path, init) {
      const s = ${G};
      const b = JSON.parse(init.body);
      if (path === "/chat/echo-copies") {
        if (!b.cancel && s.refuseArm === b.heldCopy?.message) return new Response(null, { status: 503 });
        s.arms.push(b); return new Response(null, { status: 202 });
      }
      if (path !== "/chat/native") return new Response("{}", { status: 404 });
      s.native.push(b);
      const prior = b.clientMsgId ? s.stored.get(b.clientMsgId) : undefined;
      if (prior != null) return Response.json({ ok: true, id: prior, replay: true });
      const id = ++s.nextId;
      if (b.clientMsgId) s.stored.set(b.clientMsgId, id);
      return Response.json({ ok: true, id });
    }
    export function notifyBadgesChanged() { return Promise.resolve(); }
    export const streamApiBase = () => "http://stream-api.test";
    export const streamApiWsUrl = () => "ws://stream-api.test";`;

stubModules({
  "@/app/lib/streamApi": STREAM_API,
  "./streamApi.ts": STREAM_API,
  "@/lib/db": `export default { query: async (sql, params = []) => {
      const s = ${G};
      if (/client_msg_id/.test(sql)) { const id = s.stored.get(params[1]); return { rows: id != null ? [{ id }] : [] }; }
      if (/FROM site\\.bans/.test(sql)) return { rows: [] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0 }] };
      if (/FROM site\\.lockdown_now/.test(sql)) return { rows: [{ crosspost_disabled: s.locked }] };
      if (/FROM stream\\.chat_log cl/.test(sql)) return { rows: [{ reply_username: "Sam", message: "a made-up line" }] };
      if (/platform_msg_id FROM stream\\.chat_log/.test(sql)) return { rows: [{ platform_msg_id: "parent-msg-1" }] };
      if (/access_token IS NOT NULL/.test(sql)) return { rows: [] };
      if (/SELECT DISTINCT provider, provider_account_id/.test(sql)) return { rows: s.linked.map((p) => ({ provider: p, provider_account_id: "4242" })) };
      if (/SELECT provider_account_id FROM site\\.accounts/.test(sql)) return { rows: [{ provider_account_id: "4242" }] };
      if (/SELECT 1 FROM site\\.accounts/.test(sql)) return { rows: s.linked.includes(params[1]) ? [{ "?column?": 1 }] : [] };
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "Robin", is_mod: false, is_admin: false }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ${G}.live ? { live: true } : {
      live: false,
      community: { key: "tw:otherstreamer", display_name: "Other", twitch_login: "otherstreamer", youtube_channel_id: null },
      communities: [],
    };`,
  "@/app/lib/platformTokens": `
    export async function linkedAccounts(_m, platform) {
      const s = ${G};
      return s.linked.includes(platform) ? [{ accountId: "4242", scope: s.scope, refreshFailed: false, linkedAt: 1 }] : [];
    }
    export async function getAccessToken() { return ${G}.token; }`,
  "@/app/lib/twitch": `export const twitchBroadcasterId = () => "9001"; export const twitchClientId = () => "client-made-up";`,
  "@/app/api/emotes/route": `export async function getManifest() { return {}; }`,
  "@/app/lib/atprotoClient": `export async function getAtprotoClient() { throw new Error("not in this test"); }`,
  "@/app/lib/coinsServer": `export async function debitCoins() { return { ok: true, replay: false, balance: 500 }; }
    export async function refundCoins() { return { balance: 500, replay: false }; }
    export const earn = { earnMessage: async () => {} };`,
  "@/app/lib/chatEventDelivery": `export async function deliverChatEvent() { return { outcome: "delivered", body: {} }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => null;
    export const chatRateLimitFor = () => 1000;
    export function invalidateTier() {}`,
  "@/app/lib/storePricingServer": `export const storePricing = { getPrice: async () => 50 };`,
  "@/app/lib/platformCopies": `export async function recordPlatformCopies(id, c) { ${G}.copies.push([id, c]); }
    export async function registerEchoCopy(id, c) { ${G}.copies.push([id, c]); }`,
});

// The network the server would reach: Helix users (a community streamer's id) and Send Chat Message.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.startsWith("https://api.twitch.tv/helix/users?login=otherstreamer")) return Response.json({ data: [{ id: "7007" }] });
  if (u === "https://api.twitch.tv/helix/chat/messages") {
    S.helix.push({ url: u, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return Response.json({ data: [{ message_id: "twitch-msg-1", is_sent: true }] });
  }
  return new Response("not in this test", { status: 599 });
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const { POST } = await import("./route.ts");
let n = 0;
const lineId = () => `5f0c8e2a-1b3d-4c5e-8f9a-${String(++n).padStart(12, "0")}`;

async function send(body: Record<string, unknown>) {
  const req = new Request("http://site.test/api/chat/send", { method: "POST", body: JSON.stringify({ client_msg_id: lineId(), ...body }) });
  const res = await POST(req as never);
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = JSON.parse(text); } catch { /* "OK" */ }
  return { status: res.status, json };
}
test.beforeEach(() => {
  S.scope = CHAT_ONLY; S.token = "tok-made-up"; S.linked = ["twitch"]; S.locked = false; S.live = true; S.refuseArm = null;
  S.native = []; S.arms = []; S.copies = []; S.helix = [];
});

/** The same line sent twice: once by a viewer's tab (the instruction), once by a moderator's link
 *  (what the server itself sends). The browser is handed exactly what the server would have sent. */
async function bothWays(body: Record<string, unknown>) {
  S.scope = CHAT_ONLY;
  const viewer = await send({ ...body, twitch_from_browser: true });
  assert.equal(viewer.status, 200, JSON.stringify(viewer.json));
  assert.equal(S.helix.length, 0, "the server called Twitch for a viewer's copy");
  const handOff = viewer.json?.twitchSend as { token: string; clientId: string; body: unknown };
  assert.ok(handOff, "no instruction in the answer");
  S.scope = MOD;
  const mod = await send({ ...body, twitch_from_browser: true });
  assert.equal(S.helix.length, 1, "a moderator's copy is sent by the server");
  assert.equal(mod.json?.twitchSend, undefined, "a token was handed out for a moderator's link");
  assert.deepEqual(handOff.body, S.helix[0]!.body, "the browser's request differs from the server's");
  assert.deepEqual(twitchChatHeaders(handOff.token, handOff.clientId), S.helix[0]!.headers);
  return { viewer, handOff };
}

test("a viewer's copy (Send to Twitch) is handed to the browser: the server's own request, the arm made, no copy recorded", async () => {
  const { viewer, handOff } = await bothWays({ message: "hello there", forced_destination: "twitch" });
  assert.deepEqual(handOff, { clientId: "client-made-up", token: "tok-made-up", body: { broadcaster_id: "9001", sender_id: "4242", message: "hello there" } });
  assert.equal(viewer.json?.posted, true);
  assert.equal(typeof viewer.json?.id, "number");
  assert.equal(viewer.json?.sentTo, undefined, "the copy is not reported as landed before Twitch answers");
  assert.deepEqual(S.arms[0], { nativeMsgId: viewer.json?.id, heldCopy: { platform: "twitch", platformUserId: "4242", message: "hello there" } });
  assert.deepEqual(S.copies.filter((c) => (c as [number])[0] === viewer.json?.id), [], "nothing the browser does is recorded as the copy");
});

test("the text after every transform: a leading dot is escaped the same way", async () => {
  const { handOff } = await bothWays({ message: ".5 more", forced_destination: "twitch" });
  assert.equal((handOff.body as { message: string }).message, "\u{E0000}.5 more");
});

test("a reply to a Twitch line threads natively, and both echo shapes are armed", async () => {
  const { viewer, handOff } = await bothWays({ message: "agreed", reply_to_id: 77, reply_to_platform: "twitch" });
  assert.deepEqual(handOff.body, { broadcaster_id: "9001", sender_id: "4242", message: "agreed", reply_parent_message_id: "parent-msg-1" });
  const mine = S.arms.filter((a) => a.nativeMsgId === viewer.json?.id).map((a) => (a.heldCopy as { message: string }).message);
  assert.deepEqual(mine, ["agreed", "@Sam agreed"]);
});

test("stream-api not told a copy is coming: the arm that was made is taken back and the server sends the copy, no token handed out", async () => {
  S.refuseArm = "@Sam agreed";
  const r = await send({ message: "agreed", reply_to_id: 77, reply_to_platform: "twitch", twitch_from_browser: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json?.twitchSend, undefined, "the browser was handed a copy stream-api does not expect");
  assert.ok(!JSON.stringify(r.json).includes("tok-made-up"), "the token reached the answer");
  assert.equal(S.helix.length, 1, "the server did not send the copy");
  const mine = S.arms.filter((a) => a.nativeMsgId === r.json?.id);
  assert.deepEqual(mine.map((a) => [(a.heldCopy as { message: string }).message, a.cancel === true]), [["agreed", false], ["agreed", true]],
    "the arm that was made is taken back, once");
});

test("a featured community channel: the browser is sent to that channel", async () => {
  S.live = false;
  const { handOff } = await bothWays({ message: "hi other", forced_destination: "twitch" });
  assert.equal((handOff.body as { broadcaster_id: string }).broadcaster_id, "7007");
});

test("send to all: Twitch is handed to the browser, the other platforms are sent by the server", async () => {
  S.linked = ["twitch", "kick"];
  const r = await send({ message: "to everyone", forced_destination: "all", twitch_from_browser: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(S.helix.length, 0);
  assert.ok(r.json?.twitchSend);
  assert.deepEqual(r.json?.platforms, [], "nothing landed yet");
  // This install has no Kick channel set: the server's Kick send answers as it always did.
  assert.deepEqual(r.json?.failed, [{ platform: "kick", error: "not_live" }], "the other platform's failure is reported as before");
  S.scope = MOD;
  const mod = await send({ message: "to everyone", forced_destination: "all", twitch_from_browser: true });
  assert.equal(S.helix.length, 1);
  assert.equal(mod.json?.twitchSend, undefined);
  assert.deepEqual((r.json?.twitchSend as { body: unknown }).body, S.helix[0]!.body);
});

test("only a link holding nothing but an ordinary viewer's scopes is handed over; any other grant stays on the server", async () => {
  const kept: (string | null)[] = [
    `${CHAT_ONLY} user:read:follows`,   // a scope the viewer link flow never asks for
    `${CHAT_ONLY} bits:read`,
    `${CHAT_ONLY} channel:manage:broadcast`,
    "",                                  // an empty grant
    null,                                // no stored grant
  ];
  for (const scope of kept) {
    S.scope = scope; S.helix = [];
    const r = await send({ message: "kept here", forced_destination: "twitch", twitch_from_browser: true });
    assert.equal(S.helix.length, 1, `${JSON.stringify(scope)}: the server did not send it`);
    assert.equal(r.json?.twitchSend, undefined, JSON.stringify(scope));
    assert.ok(!JSON.stringify(r.json).includes("tok-made-up"), `${JSON.stringify(scope)}: the token reached the answer`);
  }
  // The full viewer set, and a viewer link from before user:read:emotes was asked for, are handed over.
  for (const scope of ["chat:read user:read:email user:read:emotes user:write:chat", CHAT_ONLY]) {
    S.scope = scope; S.helix = [];
    const r = await send({ message: "handed over", forced_destination: "twitch", twitch_from_browser: true });
    assert.ok(r.json?.twitchSend, scope);
    assert.equal(S.helix.length, 0, scope);
  }
});

test("no capability (an old tab): the server sends it and no token leaves", async () => {
  for (const dest of ["twitch", "all"]) {
    S.helix = [];
    const r = await send({ message: "old tab", forced_destination: dest });
    assert.equal(S.helix.length, 1, dest);
    assert.equal(r.json?.twitchSend, undefined, dest);
    assert.ok(!JSON.stringify(r.json).includes("tok-made-up"), `${dest}: the token reached the answer`);
  }
});

test("a link with no token, or no Twitch link: answered exactly as before, nothing handed out", async () => {
  S.token = null;
  const r = await send({ message: "no token", forced_destination: "twitch", twitch_from_browser: true });
  assert.equal(r.status, 403);
  assert.deepEqual(r.json, { error: "not_linked", platform: "twitch" });
  assert.equal(S.arms.length, 0);
  S.token = "tok-made-up"; S.linked = [];
  const none = await send({ message: "no link", reply_to_id: 77, reply_to_platform: "twitch", twitch_from_browser: true });
  assert.equal(none.status, 200);
  assert.equal(none.json, null, "a reply from someone with no Twitch link stays on the site (plain OK)");
  assert.equal(S.helix.length + S.arms.length, 0);
});

test("the guards hold before the decision: a command, the skip list and the cross-post lock keep the line on the site", async () => {
  const cases: [string, Record<string, unknown>][] = [
    ["command", { message: "!lurk", forced_destination: "twitch" }],
    ["skip list", { message: "skipped", forced_destination: "twitch", skip_platforms: ["twitch"] }],
    ["skip list (all)", { message: "skipped all", forced_destination: "all", skip_platforms: ["twitch"] }],
  ];
  for (const [what, body] of cases) {
    const r = await send({ ...body, twitch_from_browser: true });
    assert.equal(r.json?.twitchSend, undefined, what);
  }
  S.locked = true;
  for (const dest of ["twitch", "all"]) {
    const r = await send({ message: "locked", forced_destination: dest, twitch_from_browser: true });
    assert.equal(r.json?.error, "crosspost_locked", dest);
    assert.equal(r.json?.twitchSend, undefined, dest);
  }
  assert.equal(S.helix.length + S.arms.length, 0, "Twitch was reached or armed past a guard");
});

test("a replay of the same line carries the instruction again (the first answer may be lost); an old tab's replay does not", async () => {
  const id = lineId();
  const first = await send({ client_msg_id: id, message: "once", forced_destination: "twitch", twitch_from_browser: true });
  const again = await send({ client_msg_id: id, message: "once", forced_destination: "twitch", twitch_from_browser: true });
  assert.equal(again.json?.replayed, true);
  assert.deepEqual(again.json?.twitchSend, first.json?.twitchSend);
  assert.equal(S.native.length, 1, "the replay posted the line again");
  const old = await send({ client_msg_id: id, message: "once", forced_destination: "twitch" });
  assert.equal(old.json?.twitchSend, undefined);
});
