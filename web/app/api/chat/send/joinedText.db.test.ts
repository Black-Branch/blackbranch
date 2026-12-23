// A site chat line is stored as the person wrote it: a family emoji and a rainbow flag stay whole
// (their zero-width joiners kept), a Persian word keeps its zero-width non-joiner, and the ordinary
// direction marks stay; a direction override still goes. The word filter reads its own cleaned form,
// so a blocked word with a joiner or a mark placed inside it is still refused.
//
// The real POST /api/chat/send, its stream-api call answered by stream-api's real /chat/native
// handler on a REAL database (SQL_PARSE_DATABASE_URL, a local throwaway); the line is read back from
// site.chat_messages. Sign-in, the platform senders and the route's own reads are stubs at their seams.
// Rows are scoped to `@jt-` Matrix ids, removed before and after.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Pool } from "pg";
import { stubModules } from "../../../lib/testStubs.ts";
import { BLOCKLIST } from "../../../lib/blacklist.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const ME = "@jt-kate:site.test";
const S = { native: null as null | ((body: unknown) => Promise<{ statusCode: number; body: unknown }>) };
(globalThis as unknown as { __joined: typeof S }).__joined = S;

stubModules({
  "@/lib/db": `export default { query: async (sql) => {
      if (/FROM site\\.users/.test(sql)) return { rows: [{ display_name: "kate", is_mod: false, is_admin: false }] };
      if (/FROM site\\.chat_settings/.test(sql)) return { rows: [{ slow_mode_seconds: 0 }] };
      return { rows: [] };
    }, connect: async () => { throw new Error("no transactions in this test"); } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path, init) {
      if (path !== "/chat/native") return new Response("{}", { status: 404 });
      const r = await globalThis.__joined.native(JSON.parse(init.body));
      return Response.json(r.body, { status: r.statusCode });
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
  "@/app/lib/blocklistReview": `export function recordBlocklistHit() {} export async function holdBlocklistHit() { return null; }
    export function recordLinkHit() {} export async function holdLinkHit() { return null; }`,
});

const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}";
const RAINBOW = "\u{1F3F3}️‍\u{1F308}";
const PERSIAN = "می‌خواهم"; // a word written with its ZWNJ
const MARKS = "a‎b ا‏ب ؜١";

test("a chat line is stored as written; the filter still reads its cleaned form", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must be a local throwaway in CI");
  process.env.BOT_MATRIX_ID ||= "@helperbot:site.test";
  const pool = new Pool({ connectionString: DB_URL, max: 3 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id LIKE '@jt-%'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE '@jt-%'`);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'kate')`, [ME]);

  // stream-api's own /chat/native, on the same database.
  const requireApi = createRequire(new URL("../../../../../stream-api/chat.js", import.meta.url));
  const { createChat } = requireApi("./chat.js");
  const chat = createChat({
    pool, resolveOrCreate: async () => null, resolveCanonical: async () => null,
    pronouns: { get: async () => null, set: async () => true, maybeAlejo: () => {} },
    pollEngine: { active: () => false, vote: async () => {} }, msgBuffer: [],
    broadcast: () => {}, bufferPush: () => {},
  });
  const routes: Record<string, (req: unknown, res: unknown) => Promise<void>> = {};
  const reg = (m: string) => (p: string, ...h: unknown[]) => { routes[`${m} ${p}`] = h[h.length - 1] as never; };
  chat.registerChatRoutes(
    { post: reg("POST"), get: reg("GET"), patch: reg("PATCH"), delete: reg("DELETE"), put: reg("PUT") },
    { requireInternal: (_q: unknown, _s: unknown, next: () => void) => next(), wrap: (fn: unknown) => fn },
  );
  S.native = async (body) => {
    const res = { statusCode: 200, body: null as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    await routes["POST /chat/native"]!({ body, ip: "127.0.0.1" }, res);
    return res;
  };

  const { POST } = await import("./route.ts");
  const send = async (message: string) => {
    const res = await POST(new Request("http://site.test/api/chat/send", { method: "POST", body: JSON.stringify({ message }) }) as never);
    return { status: res.status, body: await res.text() };
  };
  // The newest line of this test's person (a plain site line is answered "OK", without its id).
  const stored = async () => (await pool.query(
    `SELECT message FROM site.chat_messages WHERE matrix_id = $1 ORDER BY id DESC LIMIT 1`, [ME])).rows[0]?.message;

  for (const [what, line, want] of [
    ["the family emoji", `hi ${FAMILY}`, `hi ${FAMILY}`],
    ["the rainbow flag", `${RAINBOW} pride`, `${RAINBOW} pride`],
    ["a Persian word with its non-joiner", PERSIAN, PERSIAN],
    ["the direction marks (LRM, RLM, ALM)", MARKS, MARKS],
    ["a direction override still goes", "ab‮cd", "abcd"],
  ] as const) {
    const r = await send(line);
    assert.equal(r.status, 200, `${what}: ${r.body}`);
    assert.equal(await stored(), want, what);
  }

  // A line of only joiners and marks shows nothing: refused.
  assert.equal((await send("‍‌‎‏")).status, 400);

  // A blocked word with a joiner, a non-joiner or a mark inside: refused, never stored.
  const term = BLOCKLIST.find((e) => e.severity === 4 && e.term.length >= 4)!.term;
  const before = (await pool.query(`SELECT count(*)::int AS n FROM site.chat_messages WHERE matrix_id = $1`, [ME])).rows[0].n;
  for (const ch of ["‍", "‌", "‎", "‏", "؜"]) {
    const r = await send(`${term.slice(0, 2)}${ch}${term.slice(2)}`);
    assert.equal(r.status, 422, `U+${ch.codePointAt(0)!.toString(16)} inside a blocked word`);
  }
  const after = (await pool.query(`SELECT count(*)::int AS n FROM site.chat_messages WHERE matrix_id = $1`, [ME])).rows[0].n;
  assert.equal(after, before, "a refused line was stored");
});
