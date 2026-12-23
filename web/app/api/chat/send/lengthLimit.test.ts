// POST /api/chat/send and the length limit, RUN: a line over the person's limit is refused with 413
// and the number, never cut down to fit; a line long enough to be cut by the cleaner is refused
// too. A moderator's limit is the staff one (500 is also the cleaner's default cap: a staff line
// cut there would never measure as over).
// The database, sign-in, stream-api and the platform senders are stubs at their module seams.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/chat/send/lengthLimit.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";
import { chatCharLimit } from "../../../lib/chatLimits.ts";

const VIEWER_CHAT_CHARS = chatCharLimit({ isMod: false, isAdmin: false });
const STAFF_CHAT_CHARS = chatCharLimit({ isMod: true, isAdmin: false });

const ME = "@ll-casey:site.test";
const S = { mod: false, stored: [] as string[] };
(globalThis as unknown as { __lengthLimit: typeof S }).__lengthLimit = S;
const G = "globalThis.__lengthLimit";

stubModules({
  "@/lib/db": `export default { query: async (sql) => {
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "Casey", is_mod: ${G}.mod, is_admin: false }] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0 }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path, init) {
      if (path !== "/chat/native") return new Response("{}", { status: 404 });
      ${G}.stored.push(JSON.parse(init.body).message);
      return Response.json({ ok: true, id: 900 });
    }
    export function notifyBadgesChanged() { return Promise.resolve(); }`,
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ({ live: false });`,
  "@/app/lib/platformChat": `
    export { isRoutablePlatform } from "@/app/lib/platforms";
    export const platformOutgoingText = (m) => m;
    export const stripLongEmoteNames = async (t) => t;
    export async function sendToPlatform() { return { ok: true, platformMsgId: "pm1" }; }`,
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
async function send(message: string) {
  const res = await POST(new Request("http://site.test/api/chat/send", { method: "POST", body: JSON.stringify({ message }) }) as never);
  return { status: res.status, text: await res.text() };
}
test.beforeEach(() => { S.mod = false; S.stored = []; });

test("a viewer's line at the limit goes; one character over is refused with the number, not cut", async () => {
  assert.equal((await send("a".repeat(VIEWER_CHAT_CHARS))).status, 200);
  assert.deepEqual(S.stored, ["a".repeat(VIEWER_CHAT_CHARS)]);
  const over = await send("a".repeat(VIEWER_CHAT_CHARS + 1));
  assert.equal(over.status, 413);
  assert.match(over.text, new RegExp(`limited to ${VIEWER_CHAT_CHARS} characters`));
  assert.equal(S.stored.length, 1, "the over-limit line was stored");
});

test("a line long enough for the cleaner to cut is refused, never posted cut", async () => {
  const r = await send(`${"a".repeat(VIEWER_CHAT_CHARS - 5)} ||${"b".repeat(VIEWER_CHAT_CHARS * 3)}||`);
  assert.equal(r.status, 413);
  assert.deepEqual(S.stored, []);
});

test("a moderator's limit is the staff one", async () => {
  S.mod = true;
  assert.equal((await send("a".repeat(STAFF_CHAT_CHARS))).status, 200);
  assert.equal((await send("a".repeat(STAFF_CHAT_CHARS + 1))).status, 413);
});
