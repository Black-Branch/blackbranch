// POST /api/chat/send and the reply quote, RUN (security read S8b): the "↩ name: text" above a
// reply came from the browser — `reply_to_username`, and for a platform line `reply_to_text` — so
// anyone could post a reply that showed the streamer or a mod "saying" anything, kept in history.
// Now both come from the server's own copy of the replied-to line: the site row (or the platform
// line in stream.chat_log), only while it is visible. What the browser sends there is ignored.
// The database, sign-in, stream-api and the platform senders are stubs at their module seams.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/chat/send/replyQuote.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";

const ME = "@casey:site.test";
type Native = { reply_to_id?: unknown; reply_to_username?: unknown; reply_to_text?: unknown };
const S = {
  nativeCalls: [] as Native[], platformPrefix: [] as (string | undefined)[],
  site: new Map<number, { username: string; message: string }>(),
  platform: new Map<string, { username: string; message: string }>(),
};
(globalThis as unknown as { __replyQuote: typeof S }).__replyQuote = S;
const G = "globalThis.__replyQuote";

stubModules({
  "@/lib/db": `export default { query: async (sql, params = []) => {
      const s = ${G};
      if (/FROM site\\.chat_messages m/.test(sql) && /reply_username/.test(sql)) {
        const r = s.site.get(Number(params[0])); return { rows: r ? [{ reply_username: r.username, message: r.message }] : [] };
      }
      if (/FROM stream\\.chat_log cl/.test(sql) && /reply_username/.test(sql)) {
        const r = s.platform.get(params[1] + ":" + params[0]); return { rows: r ? [{ reply_username: r.username, message: r.message }] : [] };
      }
      if (/FROM site\\.bans/.test(sql)) return { rows: [] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0 }] };
      if (/FROM site\\.accounts/.test(sql)) return { rows: [] };
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "Casey", is_mod: false, is_admin: false }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path, init) {
      if (path !== "/chat/native") return new Response("{}", { status: 404 });
      ${G}.nativeCalls.push(JSON.parse(init.body));
      return Response.json({ ok: true, id: 900 });
    }
    export function notifyBadgesChanged() { return Promise.resolve(); }`,
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ({ live: true });`,
  "@/app/lib/platformChat": `
    export { isRoutablePlatform } from "@/app/lib/platforms";
    export const platformOutgoingText = (m, u) => (u ? "@" + u + " " + m : m);
    export const stripLongEmoteNames = async (t) => t;
    export async function sendToPlatform(_m, _p, _t, replyUser) { ${G}.platformPrefix.push(replyUser); return { ok: true, platformMsgId: "pm1" }; }`,
  "@/app/lib/coinsServer": `export async function debitCoins() { return { ok: true, replay: false, balance: 500 }; }
    export async function refundCoins() { return { balance: 500, replay: false }; }
    export const earn = { earnMessage: async () => {} };`,
  "@/app/lib/chatEventDelivery": `export async function deliverChatEvent() { return { outcome: "delivered", body: {} }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => null;
    export const chatRateLimitFor = () => 1000;
    export function invalidateTier() {}`,
  "@/app/lib/storePricingServer": `export const storePricing = { getPrice: async () => 50 };`,
  "@/app/lib/platformCopies": `export async function recordPlatformCopies() {} export async function registerEchoCopy() {}`,
});

const { POST } = await import("./route.ts");
async function send(body: Record<string, unknown>) {
  const res = await POST(new Request("http://site.test/api/chat/send", { method: "POST", body: JSON.stringify(body) }) as never);
  await res.text();
  return res.status;
}
test.beforeEach(() => {
  S.nativeCalls = []; S.platformPrefix = []; S.site.clear(); S.platform.clear();
});

const FORGED = { reply_to_username: "TheStreamer", reply_to_text: "words nobody said" };

test("a reply to a site line quotes the stored author and text, whatever the browser sent", async () => {
  S.site.set(41, { username: "Jamie", message: "real words" });
  assert.equal(await send({ message: "agreed", reply_to_id: 41, reply_to_platform: "native", ...FORGED }), 200);
  const n = S.nativeCalls[0]!;
  assert.equal(n.reply_to_id, 41);
  assert.equal(n.reply_to_username, "Jamie", "the browser chose who the quote names");
  assert.equal(n.reply_to_text, "real words");
});

test("a reply to a platform line quotes stream.chat_log's copy, on that platform only", async () => {
  S.platform.set("twitch:77", { username: "tw_viewer", message: "platform words" });
  assert.equal(await send({ message: "same", reply_to_id: 77, reply_to_platform: "twitch", ...FORGED }), 200);
  const n = S.nativeCalls[0]!;
  assert.equal(n.reply_to_username, "tw_viewer", "the browser chose who the quote names");
  assert.equal(n.reply_to_text, "platform words", "the browser chose the quoted words");
  assert.equal(n.reply_to_id, null, "a platform line's id is not a site row");
});

test("a reply to a line that is not there (deleted, made up, other platform) carries no quote at all", async () => {
  S.platform.set("kick:77", { username: "kick_viewer", message: "kick words" });
  for (const target of [{ reply_to_id: 999, reply_to_platform: "native" }, { reply_to_id: 77, reply_to_platform: "twitch" }]) {
    S.nativeCalls = [];
    assert.equal(await send({ message: "hm", ...target, ...FORGED }), 200);
    const n = S.nativeCalls[0]!;
    assert.equal(n.reply_to_username, null, "a forged name survived a missing line");
    assert.equal(n.reply_to_text, null, "forged words survived a missing line");
  }
});

test("a line that is not a reply is untouched", async () => {
  assert.equal(await send({ message: "hello", ...FORGED }), 200);
  const n = S.nativeCalls[0]!;
  assert.equal(n.reply_to_username, undefined);
  assert.equal(n.reply_to_text, undefined);
});
