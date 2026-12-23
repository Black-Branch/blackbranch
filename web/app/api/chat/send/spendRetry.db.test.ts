// A paid read-aloud answered not spoken is refunded, and the composer's next try with the SAME spend
// id is a new debit that reaches the voice: debited once more, spoken, not refunded.
//
// The real POST /api/chat/send, the real coin ledger (coinsServer.ts) on a REAL database
// (SQL_PARSE_DATABASE_URL, a local throwaway), the real delivery (chatEventDelivery.ts), and as
// stream-api its real POST /chat/event (money.js) with a made-up voice that refuses the first time.
// Beside it: what the answer carries for the composer's words when the voice refused the text and
// when it was too slow.
// Sign-in, the route's own reads and the platform senders are stubs at their seams. Rows are scoped
// to this run's `@spr…` Matrix id, removed before and after.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Pool } from "pg";
import { stubModules } from "../../../lib/testStubs.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The ledger's pool (lib/db.ts) reads DATABASE_URL when it loads: point it at the throwaway, only it.
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const RUN = `${process.pid}x${Date.now().toString(36)}`;
const ME = `@spr${RUN}:site.test`;
const PRICE = 50;

type Voice = { refuse: false | "refused" | "slow"; asked: number };
type Res = { statusCode: number; body: unknown };
const S = { voice: { refuse: "refused", asked: 0 } as Voice, event: null as null | ((body: unknown) => Promise<Res>) };
(globalThis as unknown as { __spendRetry: typeof S }).__spendRetry = S;

const streamApiStub = `export async function streamApiFetch(path, init) {
    if (path !== "/chat/event") return new Response("{}", { status: 404 });
    const r = await globalThis.__spendRetry.event(JSON.parse(init.body));
    return Response.json(r.body, { status: r.statusCode });
  }
  export function notifyBadgesChanged() { return Promise.resolve(); }
  export function streamApiWsUrl() { return "ws://127.0.0.1:1/ws"; }`;
stubModules({
  "@/lib/db": `export default { query: async (sql) => {
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "Casey", is_mod: false, is_admin: false }] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0 }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  // The route's import and chatEventDelivery.ts's own.
  "@/app/lib/streamApi": streamApiStub,
  "./streamApi.ts": streamApiStub,
  "@/app/lib/streamStatus": `export const getStreamStatus = async () => ({ live: true });`,
  "@/app/lib/platformChat": `
    export { isRoutablePlatform } from "@/app/lib/platforms";
    export const platformOutgoingText = (m) => m;
    export const stripLongEmoteNames = async (t) => t;
    export async function sendToPlatform() { return { ok: true, platformMsgId: "pm1" }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => null;
    export const chatRateLimitFor = () => 1000;
    export function invalidateTier() {}`,
  "@/app/lib/storePricingServer": `export const storePricing = { getPrice: async () => ${PRICE} };`,
  "@/app/lib/platformCopies": `export async function recordPlatformCopies() {} export async function registerEchoCopy() {}`,
  "@/app/lib/blocklistReview": `export function recordBlocklistHit() {} export async function holdBlocklistHit() { return null; }
    export function recordLinkHit() {} export async function holdLinkHit() { return null; }`,
  // stream-api's own libraries, which web's CI job does not install: money.js reaches them by name
  // (webhooks.js, rig.js) at load and this test never opens a socket.
  "socket.io-client": `export function io() { const s = { on: () => s, off: () => s, emit: () => s, connect: () => s, disconnect: () => s, close: () => s }; return s; }`,
  ws: `export class WebSocketServer { on() { return this; } close() {} }`,
});

const pool = skip ? null : new Pool({ connectionString: DB_URL, max: 1 });
async function clean() {
  if (!pool) return;
  await pool.query(`DELETE FROM site.coin_ledger WHERE matrix_id = $1`, [ME]);
  await pool.query(`DELETE FROM site.coin_wallets WHERE matrix_id = $1`, [ME]);
}

/** stream-api's real POST /chat/event, its voice made up: not spoken, for that cause, while `S.voice.refuse`. */
function streamApiEvent() {
  const requireApi = createRequire(new URL("../../../../../stream-api/money.js", import.meta.url));
  const { createMoney } = requireApi("./money.js");
  const { buildEventCard } = requireApi("./alert.js");
  const money = createMoney({
    pool: { query: async () => ({ rows: [{}], rowCount: 1 }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    economics: { stripeNet: (u: number) => u, formatUSD: (u: number) => `$${u}` },
    alert: { buildEventCard, fireStreamEffects: async () => ({}), dispatch: async () => {} },
    supportBar: { add: () => ({ deltaSeconds: 0 }), reset: () => {} },
    timer: { reset() {}, adjust() { return 0; } },
    tts: {
      speak: async () => false,
      speakPaid: async (_t: string, o: { onNotSpoken?: (d: string, terms?: boolean) => void }) => {
        S.voice.asked++;
        if (S.voice.refuse) { o.onNotSpoken?.(S.voice.refuse, S.voice.refuse === "refused"); return false; }
        return true;
      },
      stopping: () => false,
    },
    sounds: { play: async () => false },
    cleanForTTS: (t: string) => t,
    persistEventCard: async () => 901,
    maskBlacklist: (t: string) => t,
    broadcast: () => {}, bufferPush: () => {}, bufferReplace: () => {},
    ttsEnabled: () => true,
  });
  const routes: Record<string, (req: unknown, res: unknown) => Promise<void>> = {};
  const reg = (p: string, ...h: unknown[]) => { routes[p] = h[h.length - 1] as never; };
  money.registerMoneyRoutes({ post: reg, get: reg },
    { requireInternal: (_q: unknown, _s: unknown, n: () => void) => n(), requireSecret: (_q: unknown, _s: unknown, n: () => void) => n(), wrap: (fn: unknown) => fn });
  return async (body: unknown): Promise<Res> => {
    const res = { statusCode: 200, body: null as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; }, on() { return this; } };
    const quiet = console.warn;
    console.warn = () => {};
    try { await routes["/chat/event"]!({ body }, res); } finally { console.warn = quiet; }
    return res;
  };
}

after(async () => {
  await clean();
  await pool?.end();
  if (!skip) await (await import("../../../../lib/db.ts")).default.end();
});

test("a read-aloud refused and refunded, then sent again with the same spend id: debited once more and spoken", { skip }, async () => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must be a local throwaway in CI");
  process.env.BOT_MATRIX_ID ||= "@helperbot:site.test";
  await clean();
  await pool!.query(`INSERT INTO site.coin_wallets (matrix_id, balance, updated_at) VALUES ($1, 1000, now())`, [ME]);
  S.event = streamApiEvent();
  const { getBalance } = await import("../../../lib/coinsServer.ts");
  const { POST } = await import("./route.ts");
  const spendId = `sp-${RUN}-composer`;
  const send = async () => {
    const res = await POST(new Request("http://site.test/api/chat/send", {
      method: "POST",
      body: JSON.stringify({ message: "casey would like this read", spend: { mode: "tts", spendId, expectedPrice: PRICE } }),
    }) as never);
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  };
  const ledger = async () => (await pool!.query<{ kind: string; delta: string; meta: Record<string, unknown> | null }>(
    `SELECT kind, delta, meta FROM site.coin_ledger WHERE matrix_id = $1 AND kind IN ('spend', 'refund') ORDER BY id`, [ME])).rows;

  const first = await send();
  assert.equal(first.status, 502);
  assert.deepEqual(first.json, { error: "not_spoken", reason: "refused" });
  assert.equal(await getBalance(ME), 1000, "the refused try was refunded");
  const refund = (await ledger()).filter((r) => r.kind === "refund");
  assert.equal(refund.length, 1);
  assert.deepEqual(refund[0]!.meta, { reason: "not_spoken", detail: "refused" });

  S.voice.refuse = false;
  const second = await send();
  assert.equal(second.status, 200, `the second try heard the first try's answer: ${JSON.stringify(second.json)}`);
  assert.equal(second.json.ok, true);
  assert.equal(S.voice.asked, 2, "the voice was asked once per debit");
  assert.equal(await getBalance(ME), 1000 - PRICE, "debited once, for the try that was spoken");
  const rows = await ledger();
  assert.deepEqual(rows.map((r) => [r.kind, Number(r.delta)]), [["spend", -PRICE], ["refund", PRICE], ["spend", -PRICE]],
    "two debits and one refund, nothing refunded twice");

  // The same request again (a double click): a replay of the debit, no third debit, the voice not asked.
  const third = await send();
  assert.equal(third.status, 200);
  assert.equal(S.voice.asked, 2);
  assert.equal(await getBalance(ME), 1000 - PRICE);
});

test("too slow: the answer keeps the voice reason (the old words) and the refund row says slow", { skip }, async () => {
  await clean();
  await pool!.query(`INSERT INTO site.coin_wallets (matrix_id, balance, updated_at) VALUES ($1, 1000, now())`, [ME]);
  S.event = streamApiEvent();
  S.voice = { refuse: "slow", asked: 0 };
  const { getBalance } = await import("../../../lib/coinsServer.ts");
  const { POST } = await import("./route.ts");
  const res = await POST(new Request("http://site.test/api/chat/send", {
    method: "POST",
    body: JSON.stringify({ message: "casey waits for this", spend: { mode: "tts", spendId: `sp-${RUN}-slow`, expectedPrice: PRICE } }),
  }) as never);
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "not_spoken", reason: "voice" });
  assert.equal(await getBalance(ME), 1000, "refunded");
  const refund = (await pool!.query<{ meta: Record<string, unknown> | null }>(
    `SELECT meta FROM site.coin_ledger WHERE matrix_id = $1 AND kind = 'refund'`, [ME])).rows;
  assert.deepEqual(refund.map((r) => r.meta), [{ reason: "not_spoken", detail: "slow" }]);
});
