// POST /api/points/spend/sticker-boost at the sticker's largest size (task 109), RUN: the real route,
// with the database, the sign-in check, the coin ledger, the price table and stream-api stubbed at
// their module seams. A boost is charged exactly what the viewer chose; it may choose at most the
// growth the sticker has left (never less than the floor, which pays for the re-post); a choice past
// that is refused and charges nothing, also when another boost got there first; a retry of a boost
// that landed is answered as the first; a restarted server keeps the rule (it lives in the database).
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/api/points/spend/sticker-boost/boostLimit.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "../../../../lib/testTsx.ts";
import { STICKER_BASE_COINS, STICKER_BOOST_CAP } from "../../../../lib/coins.ts";

const ME = "@boostlook:site.test";
const FLOOR = 10;
type State = {
  sum: number;                    // the sticker's boosts so far (site.sticker_boosts)
  sumInLock: number | null;       // what the locked re-read finds (another boost landed between)
  ledger: Set<string>;            // spend refs already debited
  debits: { amount: number; ref: string }[];
  refunds: { amount: number; ref: string }[];
  inserts: number[];
  deliveries: { coins: number; boostCoins: number }[];
  tx: string[];
  outcome: "delivered" | "refused";
  reserveBreaks: boolean;         // the reserve's INSERT and then its ROLLBACK both fail (a dropped connection)
  released: (Error | undefined)[]; // what each checked-out connection was released with
  releaseChanges: boolean;        // the refused boost's release changed the stored total
  told: { path: string; body: unknown }[]; // calls to stream-api outside the delivery
  tellFails: boolean;             // stream-api cannot be told
};
const S: State = { sum: 0, sumInLock: null, ledger: new Set(), debits: [], refunds: [], inserts: [], deliveries: [], tx: [], outcome: "delivered", reserveBreaks: false, released: [], releaseChanges: false, told: [], tellFails: false };
const reset = (sum: number) => Object.assign(S, { sum, sumInLock: null, ledger: new Set<string>(), debits: [], refunds: [], inserts: [], deliveries: [], tx: [], outcome: "delivered", reserveBreaks: false, released: [], releaseChanges: false, told: [], tellFails: false } satisfies State);
(globalThis as unknown as { __boostTest: State }).__boostTest = S;
const G = "globalThis.__boostTest";

const STUBS: Record<string, string> = {
  "@/lib/db": `
    const s = () => ${G};
    const card = { emoteName: "LookSticker", emoteUrl: "https://example.org/s.png", username: "Look" };
    export default {
      query: async (sql, params = []) => {
        if (/FROM site\\.chat_messages WHERE id/.test(sql)) return { rows: [{ event_kind: "sticker", event_json: card }] };
        if (/site\\.coin_ledger/.test(sql) && /site\\.sticker_boosts/.test(sql))
          return { rows: [{ total: String(s().sum), seen: s().ledger.has(params[1]) }] };
        if (/DELETE FROM site\\.sticker_boosts/.test(sql)) return { rows: [] };
        throw new Error("unexpected query: " + sql);
      },
      connect: async () => ({
        query: async (sql) => {
          s().tx.push(sql.trim().split(/\\s+/)[0]);
          if (/SUM\\(coins\\)/.test(sql)) return { rows: [{ total: String(s().sumInLock ?? s().sum) }] };
          if (s().reserveBreaks && /^(INSERT|ROLLBACK)/.test(sql.trim())) throw new Error("connection lost");
          if (/INSERT INTO site\\.sticker_boosts/.test(sql)) { s().inserts.push(1); return { rows: [{ id: 900 + s().inserts.length }] }; }
          if (/^UPDATE site\\.chat_messages/.test(sql.trim())) return { rows: [], rowCount: s().releaseChanges ? 1 : 0 };
          return { rows: [] };
        },
        release(err) { s().released.push(err); },
      }),
    };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "${ME}"; }`,
  "@/app/lib/coinsServer": `
    export async function debitCoins({ amount, ref }) {
      const s = ${G};
      if (s.ledger.has(ref)) return { ok: true, replay: true, balance: 500 };
      s.ledger.add(ref); s.debits.push({ amount, ref });
      return { ok: true, replay: false, balance: 500 - amount };
    }
    export async function refundCoins({ amount, ref }) { ${G}.refunds.push({ amount, ref }); return { balance: 500, replay: false }; }`,
  // stickerBoostRelease.ts's own import: the one way it reaches stream-api.
  "./streamApi.ts": `export async function streamApiFetch(path, init) {
      const s = ${G};
      if (s.tellFails) throw new Error("connect ECONNREFUSED");
      s.told.push({ path, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    }`,
  "@/app/lib/storePricingServer": `export const storePricing = { getPrice: async () => ${FLOOR} };`,
  "@/app/lib/chatEventDelivery": `export async function deliverChatEvent(p) {
      const s = ${G};
      if (s.outcome === "refused") return { outcome: "refused", status: 404, body: {} };
      s.deliveries.push({ coins: p.coins, boostCoins: p.boostCoins });
      s.sum += p.coins;                       // stream-api took it: the boost row stands
      return { outcome: "delivered", body: {} };
    }`,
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

type Route = { POST: (req: Request) => Promise<Response> };
let n = 0;
/** The route as a new server process loads it: its own module state (the per-viewer cooldown). */
const freshRoute = async (): Promise<Route> => (await import(`./route.ts?boost${++n}`)) as Route;
const boost = (r: Route, amount: number, spendId = `spend-${++n}-xxxxxxxx`) =>
  r.POST(new Request("https://example.org/api/points/spend/sticker-boost", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ originalMessageId: 42, amount, spendId }),
  }));

test("the charge is exactly what the viewer chose, within the growth the sticker has left", async () => {
  reset(0);
  const res = await boost(await freshRoute(), 70);
  assert.equal(res.status, 200);
  const body = await res.json() as { charged: number; cumulative: number };
  assert.deepEqual(S.debits.map((d) => d.amount), [70]);
  assert.equal(body.charged, 70);
  assert.equal(body.cumulative, STICKER_BASE_COINS + 70);
  assert.deepEqual(S.deliveries, [{ coins: 70, boostCoins: STICKER_BASE_COINS + 70 }]);
  assert.deepEqual(S.refunds, []);
});

test("a choice past the growth left is refused and charges nothing", async () => {
  reset(200); // 210 of 250: 40 points of growth left
  const res = await boost(await freshRoute(), 50);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "past_max", min: FLOOR, max: STICKER_BOOST_CAP - STICKER_BASE_COINS - 200, cumulative: STICKER_BASE_COINS + 200 });
  assert.equal(S.debits.length, 0, "nothing debited");
  assert.deepEqual(S.refunds, [], "nothing to refund");
  assert.deepEqual(S.inserts, []);
  assert.deepEqual(S.deliveries, [], "no re-post");
  // The growth left, exactly, is taken.
  const ok = await boost(await freshRoute(), 40);
  assert.equal(ok.status, 200);
  assert.deepEqual(S.debits.map((d) => d.amount), [40]);
});

test("at its largest a boost is the re-post alone: the floor, and nothing more for size", async () => {
  reset(STICKER_BOOST_CAP - STICKER_BASE_COINS); // 250 of 250
  const more = await boost(await freshRoute(), FLOOR * 2);
  assert.equal(more.status, 409);
  assert.deepEqual(await more.json(), { error: "past_max", min: FLOOR, max: FLOOR, cumulative: STICKER_BOOST_CAP });
  assert.equal(S.debits.length, 0);
  const repost = await boost(await freshRoute(), FLOOR);
  assert.equal(repost.status, 200);
  assert.deepEqual(S.debits.map((d) => d.amount), [FLOOR], "the floor, charged exactly");
  assert.equal(S.deliveries.length, 1, "the sticker is re-posted");
});

test("another boost got there first: the locked re-read refuses, rolls back, and refunds in full", async () => {
  reset(200);          // the viewer sees 40 left and picks 40 …
  S.sumInLock = 240;   // … while another viewer's 40 lands first
  const res = await boost(await freshRoute(), 40);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "past_max", min: FLOOR, max: FLOOR, cumulative: STICKER_BOOST_CAP }, "the answer carries the sticker's real total");
  assert.deepEqual(S.debits.map((d) => d.amount), [40]);
  assert.deepEqual(S.refunds.map((d) => d.amount), [40], "the whole amount back: nothing charged");
  assert.equal(S.refunds[0]!.ref, S.debits[0]!.ref, "refunded against the same spend");
  assert.ok(S.tx.includes("ROLLBACK") && !S.tx.includes("COMMIT"), "no boost row written");
  assert.deepEqual(S.inserts, []);
  assert.deepEqual(S.deliveries, [], "no re-post");
});

test("a reserve whose rollback also failed destroys its connection, and the viewer is refunded in full", async () => {
  reset(0);
  S.reserveBreaks = true;
  const res = await boost(await freshRoute(), 20);
  assert.equal(res.status, 500);
  assert.deepEqual(S.refunds.map((d) => d.amount), [20], "the whole amount back");
  assert.equal(S.released.length, 1, "one connection, released once");
  assert.ok(S.released[0] instanceof Error, "released WITH the rollback's error: the pool destroys it, never hands it on mid-transaction");
  // A reserve that commits gives its connection back to the pool as usual.
  reset(0);
  assert.equal((await boost(await freshRoute(), 20)).status, 200);
  assert.equal(S.released.length, 1);
  assert.ok(S.released[0] === undefined, "a committed reserve's connection is kept");
});

test("retry: the same spend after it took the sticker to its largest is answered as the first, never refused or charged again", async () => {
  reset(200);
  const route = await freshRoute();
  const spendId = "retry-spend-0001";
  const first = await boost(route, 40, spendId);
  assert.equal(first.status, 200);
  assert.equal(S.sum, 240, "the sticker is at its largest now");
  const again = await boost(await freshRoute(), 40, spendId);
  assert.equal(again.status, 200, "the retry is not refused for the size its own first attempt reached");
  assert.deepEqual(S.debits.map((d) => d.amount), [40], "charged once");
  assert.equal(S.deliveries.length, 1, "re-posted once");
});

test("restart: a new server process keeps the limit — it is read from the sticker's boosts, not memory", async () => {
  reset(STICKER_BOOST_CAP - STICKER_BASE_COINS);
  for (let i = 0; i < 2; i++) {
    const res = await boost(await freshRoute(), FLOOR + 1);
    assert.equal(res.status, 409);
  }
  assert.equal(S.debits.length, 0);
});

test("lose the race, try again at once, succeed: the refund also lifts the five-second wait", async () => {
  reset(200);
  S.sumInLock = 240;
  const route = await freshRoute();
  const lost = await boost(route, 40);
  assert.equal(lost.status, 409);
  S.sum = 240; S.sumInLock = null;   // the other viewer's boost stands
  const again = await boost(route, FLOOR);
  assert.equal(again.status, 200, "not throttled: the boost that lost never happened");
  assert.deepEqual(S.debits.map((d) => d.amount), [40, FLOOR]);
  assert.deepEqual(S.refunds.map((d) => d.amount), [40]);
});

test("a boost stream-api refused is refunded, and the viewer may try again at once", async () => {
  reset(0);
  S.outcome = "refused";
  const route = await freshRoute();
  assert.equal((await boost(route, 20)).status, 502);
  assert.deepEqual(S.refunds.map((d) => d.amount), [20]);
  S.outcome = "delivered";
  assert.equal((await boost(route, 20)).status, 200, "not throttled");
});

test("a refused boost whose release changed the stored total: refunded first, then stream-api is told the sticker's id", async () => {
  reset(0);
  S.outcome = "refused";
  S.releaseChanges = true;
  assert.equal((await boost(await freshRoute(), 20)).status, 502);
  assert.deepEqual(S.refunds.map((d) => d.amount), [20]);
  assert.deepEqual(S.told, [{ path: "/chat/sticker-total", body: { messageId: 42 } }], "ids only: stream-api reads the size itself");
  // Nothing changed: nothing to tell.
  reset(0);
  S.outcome = "refused";
  assert.equal((await boost(await freshRoute(), 20)).status, 502);
  assert.deepEqual(S.told, []);
  // stream-api cannot be told: the refund stands and the answer is the same.
  reset(0);
  S.outcome = "refused";
  S.releaseChanges = true;
  S.tellFails = true;
  assert.equal((await boost(await freshRoute(), 20)).status, 502);
  assert.deepEqual(S.refunds.map((d) => d.amount), [20], "the refund is never undone");
  assert.deepEqual(S.debits.map((d) => d.amount), [20], "and nothing is charged again");
});

test("a boost that happened still starts the five-second wait", async () => {
  reset(0);
  const route = await freshRoute();
  assert.equal((await boost(route, 20)).status, 200);
  const next = await boost(route, 20);
  assert.equal(next.status, 429);
  assert.equal(S.debits.length, 1);
});

test("an amount that is not a whole number of points is refused and charges nothing", async () => {
  for (const amount of ["abc", 9.6, "1e2", [10], "10", null, true, -10, 0, 10.0000001]) {
    reset(0);
    const res = await boost(await freshRoute(), amount as unknown as number);
    assert.equal(res.status, 400, `${JSON.stringify(amount)} refused`);
    assert.equal(S.debits.length, 0, `${JSON.stringify(amount)} charged nothing`);
  }
  reset(0);
  const whole = await boost(await freshRoute(), 10.0); // 10.0 is the number 10
  assert.equal(whole.status, 200);
});
