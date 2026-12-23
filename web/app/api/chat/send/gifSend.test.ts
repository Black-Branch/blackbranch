// POST /api/chat/send with a GIF line (the composer's GIPHY picker), RUN: the real route, with the
// database, stream-api, the sign-in check, the entitlement read and the platform senders stubbed at
// their module seams. The room's GIF setting decides who may send one; the line must be one GIF keyed
// by its whole text at an address the GIF rule accepts; one person waits the room's seconds between
// GIFs; a Twitch copy carries the text alone. What /chat/native does with the map it is handed (the
// row, the broadcast) is proven on the real schema by stream-api/chat-gifs.db.test.js.
//
// Run: systemd-run --user --scope -p MemoryMax=3G --quiet node --test app/api/chat/send/gifSend.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "../../../lib/testTsx.ts";

const ME = "@robin:site.test";
type State = {
  gifMode: string; gap: number; tier: string | null; mod: boolean;
  nativeCalls: Record<string, unknown>[];
  platformSends: { platform: string; text: string }[];
  nextId: number;
  /** How many /chat/native calls answer 502 (stream-api down) before it stores lines again. */
  nativeFails: number;
};
const S: State = { gifMode: "subscribers", gap: 30, tier: null, mod: false, nativeCalls: [], platformSends: [], nextId: 500, nativeFails: 0 };
(globalThis as unknown as { __gifSendTest: State }).__gifSendTest = S;
const G = "globalThis.__gifSendTest";

const STUBS: Record<string, string> = {
  "@/lib/db": `export default { query: async (sql) => {
      const s = ${G};
      if (/client_msg_id/.test(sql)) return { rows: [] };
      if (/FROM site\\.bans/.test(sql)) return { rows: [] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0, gif_mode: s.gifMode, gif_gap_seconds: s.gap, gif_rating: "pg" }] };
      if (/FROM site\\.accounts a WHERE[\\s\\S]*access_token IS NULL/.test(sql)) return { rows: [] };
      if (/FROM site\\.accounts/.test(sql)) return { rows: [{ provider: "twitch", provider_account_id: "t1" }] };
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "Robin", is_mod: s.mod, is_admin: false }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path, init) {
      const s = ${G};
      if (path !== "/chat/native") return new Response("{}", { status: 404 });
      if (s.nativeFails > 0) { s.nativeFails--; return new Response("{}", { status: 502 }); }
      s.nativeCalls.push(JSON.parse(init.body));
      return Response.json({ ok: true, id: ++s.nextId });
    }
    export function notifyBadgesChanged() { return Promise.resolve(); }`,
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ({ live: true });`,
  "@/app/lib/platformChat": `
    export { isRoutablePlatform } from "@/app/lib/platforms";
    export const platformOutgoingText = (m, u) => (u ? "@" + u + " " + m : m);
    export const stripLongEmoteNames = async (t) => t;
    export async function sendToPlatform(_m, p, text) { ${G}.platformSends.push({ platform: p, text }); return { ok: true, platformMsgId: "pm1" }; }`,
  "@/app/lib/coinsServer": `
    export async function debitCoins() { return { ok: true, replay: false, balance: 500 }; }
    export async function refundCoins() { return { balance: 500, replay: false }; }
    export const earn = { earnMessage: async () => {} };`,
  "@/app/lib/chatEventDelivery": `export async function deliverChatEvent() { return { outcome: "delivered", body: {} }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => ${G}.tier;
    export const chatRateLimitFor = () => 1000;
    export function invalidateTier() {}`,
  "@/app/lib/storePricingServer": `export const storePricing = { getPrice: async () => 50 };`,
  "@/app/lib/platformCopies": `export async function recordPlatformCopies() {} export async function registerEchoCopy() {}`,
};
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    return specifier in STUBS ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

type Route = typeof import("./route.ts");
let n = 0;
/** The route as a new server process loads it: its own caches and its own last-GIF times. */
const freshRoute = async (): Promise<Route> => (await import(`./route.ts?gif=${++n}`)) as Route;

const ID = "xT9IgG50Fb7Mi0prBC";
const URL1 = `https://media2.giphy.com/media/${ID}/200.gif?cid=0b1c2d3e&rid=200.gif&ct=g`;
const TEXT = "[Happy Dance GIF by Made Up Studio]";
const GIFS = { [TEXT]: { id: ID, url: URL1, w: 356, h: 200 } };

async function send(POST: Route["POST"], body: Record<string, unknown>) {
  const req = new Request("http://site.test/api/chat/send", { method: "POST", body: JSON.stringify(body) });
  const res = await POST(req as never);
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = JSON.parse(text); } catch { /* "OK" */ }
  return { status: res.status, json };
}
const gifSend = (POST: Route["POST"], extra: Record<string, unknown> = {}) =>
  send(POST, { message: TEXT, gifs: GIFS, client_msg_id: crypto.randomUUID(), ...extra });

test.beforeEach(() => {
  S.gifMode = "subscribers"; S.gap = 30; S.tier = null; S.mod = false;
  S.nativeCalls = []; S.platformSends = []; S.nativeFails = 0;
});

test("a GIF that did not post starts no wait: the next GIF goes at once, then the wait starts", async () => {
  S.gifMode = "everyone"; S.gap = 30;
  for (const forced_destination of [undefined, "twitch", "all"]) {
    const { POST } = await freshRoute();
    S.nativeCalls = []; S.nativeFails = 1;
    const failed = await gifSend(POST, forced_destination ? { forced_destination } : {});
    assert.equal(S.nativeCalls.length, 0, `${forced_destination ?? "site"}: the failed GIF was stored`);
    assert.ok(failed.json?.posted !== true, `${forced_destination ?? "site"}: answered posted`);
    const retry = await gifSend(POST, forced_destination ? { forced_destination } : {});
    assert.notEqual(retry.status, 429, `${forced_destination ?? "site"}: a failed send started the wait`);
    assert.equal(S.nativeCalls.length, 1, `${forced_destination ?? "site"}: the retry was not stored`);
    assert.equal((await gifSend(POST, forced_destination ? { forced_destination } : {})).status, 429,
      `${forced_destination ?? "site"}: a posted GIF started no wait`);
  }
});

test("subscribers only: a viewer without a subscription is refused and nothing is posted", async () => {
  const { POST } = await freshRoute();
  const r = await gifSend(POST);
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, "gif_subscribers");
  assert.equal(S.nativeCalls.length, 0);
  // A text line from the same viewer still goes: only the GIF is refused.
  assert.equal((await send(POST, { message: "nice" })).status, 200);
  assert.equal(S.nativeCalls.length, 1);
});

test("subscribers only: a subscriber's GIF is posted with its one GIF under the line's text", async () => {
  S.tier = "supporter";
  const { POST } = await freshRoute();
  const r = await gifSend(POST);
  assert.equal(r.status, 200);
  assert.equal(S.nativeCalls.length, 1);
  assert.equal(S.nativeCalls[0]!.message, TEXT);
  assert.deepEqual(S.nativeCalls[0]!.gifs, GIFS);
});

test("subscribers only: a moderator without a subscription may send one", async () => {
  S.mod = true;
  const { POST } = await freshRoute();
  assert.equal((await gifSend(POST)).status, 200);
  assert.deepEqual(S.nativeCalls[0]!.gifs, GIFS);
});

test("the room's GIFs off: refused for everyone", async () => {
  S.gifMode = "off"; S.tier = "supporter";
  const { POST } = await freshRoute();
  const r = await gifSend(POST);
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, "gif_off");
  assert.equal(S.nativeCalls.length, 0);
});

test("an address off the GIF rule's list, a text that is not the GIF's, or two GIFs: refused, nothing posted", async () => {
  S.gifMode = "everyone";
  const { POST } = await freshRoute();
  const cases: Record<string, unknown>[] = [
    { gifs: { [TEXT]: { id: ID, url: `https://media.example.test/media/${ID}/200.gif` } } },
    { gifs: { [TEXT]: { id: ID, url: `http://media2.giphy.com/media/${ID}/200.gif` } } },
    { gifs: { [TEXT]: { id: "not an id!", url: URL1 } } },
    { gifs: { [TEXT]: { id: ID, url: URL1, w: 4000, h: 200 } } },
    { message: `look ${TEXT}` },
    { gifs: { ...GIFS, "[Another GIF]": { id: ID, url: URL1 } }, message: TEXT },
    { gifs: {} },
  ];
  for (const c of cases) {
    const r = await gifSend(POST, c);
    assert.equal(r.status, 400, JSON.stringify(c));
    assert.equal(r.json?.error, "bad_gif", JSON.stringify(c));
  }
  assert.equal(S.nativeCalls.length, 0, "a refused GIF line reached /chat/native");
});

test("a redacted line cannot carry a GIF", async () => {
  S.gifMode = "everyone"; S.tier = "supporter";
  const { POST } = await freshRoute();
  const r = await gifSend(POST, { encrypted: true });
  assert.equal(r.status, 400);
  assert.equal(S.nativeCalls.length, 0);
});

test("inside the room's seconds between GIFs: the second GIF is refused, a text line is not", async () => {
  S.gifMode = "everyone"; S.gap = 30;
  const { POST } = await freshRoute();
  assert.equal((await gifSend(POST)).status, 200);
  const again = await gifSend(POST);
  assert.equal(again.status, 429);
  assert.equal(again.json?.error, "gif_wait");
  assert.ok(typeof again.json?.retryAfterSeconds === "number" && again.json.retryAfterSeconds > 0 && again.json.retryAfterSeconds <= 30);
  assert.equal(S.nativeCalls.length, 1, "the GIF inside the gap was posted");
  assert.equal((await send(POST, { message: "and words" })).status, 200);
  assert.equal(S.nativeCalls.length, 2);
  // With no gap set, GIFs follow one another.
  S.gap = 0;
  const { POST: other } = await freshRoute();
  assert.equal((await gifSend(other)).status, 200);
  assert.equal((await gifSend(other)).status, 200);
});

test("a GIF sent to Twitch: the site line carries the GIF, the Twitch copy only its text", async () => {
  S.gifMode = "everyone";
  const { POST } = await freshRoute();
  const r = await gifSend(POST, { forced_destination: "twitch" });
  assert.equal(r.status, 200);
  assert.deepEqual(S.nativeCalls[0]!.gifs, GIFS);
  assert.deepEqual(S.platformSends.map((x) => [x.platform, x.text]), [["twitch", TEXT]]);
  // And through "all": the one site line keeps the GIF, the copy is the text.
  S.nativeCalls = []; S.platformSends = []; S.gap = 0;
  const { POST: all } = await freshRoute();
  assert.equal((await gifSend(all, { forced_destination: "all" })).status, 200);
  assert.deepEqual(S.nativeCalls[0]!.gifs, GIFS);
  assert.deepEqual(S.platformSends.map((x) => [x.platform, x.text]), [["twitch", TEXT]]);
});
