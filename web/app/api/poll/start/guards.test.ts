// POST /api/poll/start, RUN (security read S8a + S8c): a poll's question and options land on
// everyone's chat and on the stream overlay, yet starting one checked only role or Supporter — a
// banned Supporter could start one, and its words skipped the word filter every chat line passes.
// And a timed-out moderator still started polls as a moderator. Now: the ban check first, then
// the role through the mod gate, then every word through the same classifier as a chat line.
// The classifier is the real one (blacklist.ts); the database, sign-in and stream-api are stubs.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/poll/start/guards.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";
import { classify } from "../../../lib/blacklist.ts";
import { BLOCKLIST } from "../../../lib/blacklist.ts";
import { sanitizeChatMessage } from "../../../lib/sanitize.ts";

const ME = "@riley:site.test";
const S = { banned: false, mod: false, tier: null as string | null, started: 0, hits: [] as string[], sent: [] as { question: string; options: string[] }[] };
(globalThis as unknown as { __pollGuards: typeof S }).__pollGuards = S;
const G = "globalThis.__pollGuards";

stubModules({
  "@/lib/db": `export default { query: async (sql) => {
      const s = ${G};
      if (/FROM site\\.bans/.test(sql) && !/FROM site\\.users/.test(sql)) return { rows: s.banned ? [{ expires_at: null }] : [] };
      if (/FROM site\\.users/.test(sql)) return { rows: [{ is_mod: s.mod, is_admin: false, banned: s.banned, display_name: "Riley" }] };
      return { rows: [] };
    } };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/auth": `export async function auth() { return { user: { id: "${ME}" } }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => ${G}.tier;`,
  "@/app/lib/streamApi": `export async function streamApiFetch(_p, init) { ${G}.started++; ${G}.sent.push(JSON.parse(init.body)); return Response.json({ ok: true }); }`,
  "@/app/lib/blocklistReview": `export function recordBlocklistHit({ text }) { ${G}.hits.push(text); }`,
});

const { POST } = await import("./route.ts");

async function start(body: Record<string, unknown>) {
  const res = await POST(new Request("https://site.test/api/poll/start", { method: "POST", body: JSON.stringify(body) }) as never);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}
const POLL = { question: "Which map next?", options: ["North", "South"], durationSec: 60 };
test.beforeEach(() => { S.banned = false; S.mod = false; S.tier = "supporter"; S.started = 0; S.hits = []; S.sent = []; });

// A term the shipped list refuses or holds, taken from the list itself so no word is written here.
const term = BLOCKLIST.find((t) => classify(t.term).action !== "allow")!.term;

test("a Supporter starts a clean poll (unchanged)", async () => {
  assert.equal((await start(POLL)).status, 200);
  assert.equal(S.started, 1);
});

test("a banned or timed-out Supporter cannot start a poll", async () => {
  S.banned = true;
  const r = await start(POLL);
  assert.equal(r.status, 403);
  assert.equal(r.json?.error, "banned");
  assert.equal(S.started, 0, "the poll reached stream-api");
});

test("a timed-out moderator with no Supporter tier starts no poll: the mod gate says no", async () => {
  S.mod = true; S.tier = null;
  S.banned = false;
  assert.equal((await start(POLL)).status, 200, "a moderator in good standing starts one");
  S.started = 0;
  S.banned = true;
  assert.equal((await start(POLL)).status, 403);
  assert.equal(S.started, 0);
});

test("the word filter reads the question and every option, and the refusal is recorded for mods", async () => {
  for (const [where, poll] of [
    ["question", { ...POLL, question: `Is ${term} ok?` }],
    ["option", { ...POLL, options: ["North", `so ${term}`] }],
  ] as const) {
    S.hits = [];
    const r = await start(poll);
    assert.equal(r.status, 422, `a filtered word in the ${where} was let through`);
    assert.equal(r.json?.error, "word_filter");
    assert.equal(S.hits.length, 1, "a refused poll left mods no record");
  }
  assert.equal(S.started, 0, "a filtered poll reached stream-api");
});

// Second seat's fix check: a chat line is cleaned of invisible characters before the filter reads
// it; poll text was only trimmed, so a zero-width space inside a filtered word passed a poll and
// was blocked in chat. Both doors now clean first, with the same function.
test("an invisible character inside a filtered word is caught on the poll path as on the chat path", async () => {
  const hidden = `${term.slice(0, 1)}​${term.slice(1)}`;
  assert.notEqual(classify(sanitizeChatMessage(`so ${hidden}`)).action, "allow", "the chat path lets it through: this test would be vacuous");
  for (const [where, poll] of [
    ["question", { ...POLL, question: `Is ${hidden} ok?` }],
    ["option", { ...POLL, options: ["North", `so ${hidden}`] }],
  ] as const) {
    assert.equal((await start(poll)).status, 422, `an invisible character carried a filtered word past the poll filter (${where})`);
  }
  assert.equal(S.started, 0);
});

test("a poll's words are kept as written (a joined emoji whole); an option of only invisible characters is dropped, a question of them refused", async () => {
  const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
  assert.equal((await start({ ...POLL, options: [`North ${family}`, "South", "‍​"] })).status, 200);
  assert.deepEqual(S.sent[0]?.options, [`North ${family}`, "South"]);
  assert.equal((await start({ ...POLL, options: ["North", "‌"] })).status, 400, "one real option is no poll");
  assert.equal((await start({ ...POLL, question: "‎‏" })).status, 400);
});

test("starting polls is a tier's perk: a tier without it is refused, a tier with it starts one, a moderator needs none", async () => {
  const { createInstanceReader } = await import("../../../lib/instanceConfigServer.ts");
  const R = globalThis as typeof globalThis & { __instanceReader?: ReturnType<typeof createInstanceReader> };
  const before = R.__instanceReader;
  const tiers = [
    { id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ["badge", "chat"], hidden: false },
    { id: "t_gold", name: "Gold", priceId: "price_gold", badgeId: null, perks: ["polls"], hidden: false },
  ];
  const r = createInstanceReader({
    env: () => ({}), queryPlain: async () => [{ key: "billing.tiers", value: JSON.stringify(tiers) }], fetchSecrets: async () => ({ values: {} }),
    queryChainBuilt: async () => false, now: () => Date.now(), log: { warn() {}, error() {}, log() {} },
  });
  assert.equal(await r.load(), true);
  R.__instanceReader = r;
  try {
    S.tier = "supporter";
    const refused = await start(POLL);
    assert.equal(refused.status, 403);
    assert.equal(refused.json?.error, "subscribers_only");
    assert.equal(S.started, 0);
    S.tier = "t_gold";
    assert.equal((await start(POLL)).status, 200);
    S.tier = null; S.mod = true;
    assert.equal((await start(POLL)).status, 200);
  } finally { R.__instanceReader = before; }
});

test("what is posted is the cleaned text: no invisible characters reach the card or the overlay", async () => {
  assert.equal((await start({ ...POLL, question: "Which​ map‮ next?", options: ["No⁠rth", "South"] })).status, 200);
  assert.deepEqual({ question: S.sent[0]?.question, options: S.sent[0]?.options }, { question: "Which map next?", options: ["North", "South"] });
});
