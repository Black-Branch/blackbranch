// Task 108: the owed-credit edges task 96 left (site.ledger_credits, ledgerCredits.ts).
//
//   1. A credit stream-api REFUSED has a way out of the Admin Panel's owed box: "Send again" (the
//      stored payload, the same spendId, exactly as a sweep sends it) or "Settled by hand" (v194:
//      who and when, never `delivered_at`, never sent again by any path). Both safe against a double
//      click and two admins at once; a row that is not refused any more is not touched.
//   2. A credit already on its way does not carry a deleted person's name: every attempt (the inline
//      retries, the timeout's retry, the in-flight follow-up, a row a sweep claimed) sends what the
//      row holds NOW.
//   3. A payment recorded in the same instant as its payer's account deletion: the credit writers
//      take the deletion's `billing:viewer:<id>` lock, so the two serialise, and either order ends
//      with no name left on the credit or the donations row.
//
// Against a REAL database (SQL_PARSE_DATABASE_URL: a local throwaway one), the real ledger, the real
// recorders and the real erase (accountDeletion.ts eraseSiteData). stream-api is a fake: the `send`
// dependency, or — for item 2 — the real broadcastChatEvent over a stubbed fetch.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool, type PoolClient } from "pg";
import type Stripe from "stripe";

process.env.STREAM_API_URL ??= "http://stream-api.test"; // fetch is stubbed in item 2; nothing leaves
const { createLedgerCredits, QUIET_AFTER_MS } = await import("./ledgerCredits.ts");
const { createDonationRecorder } = await import("./donationRecorder.ts");
const { createPaypalWebhookHandlers } = await import("./paypalWebhookHandlers.ts");
const { createPaidInvoiceCredit } = await import("./paidInvoiceCredit.ts");
const { eraseSiteData } = await import("./accountDeletion.ts");
const { broadcastChatEvent } = await import("./chatEventDelivery.ts");
const { startAttempt, endAttempt } = await import("./accountDeletion.ts");
const { createMoneyCredits } = await import("./coinsServer.ts");

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The suites that put rows in site.ledger_credits run one at a time (a sweep claims every due row: task 113).
const { holdLedgerSweepLock } = await import("./fixtures/ledgerSweepLock.ts");
const lockPool = skip ? null : new Pool({ connectionString: DB_URL, max: 1 });
let releaseLedgerLock: (() => Promise<void>) | null = null;
before(async () => { if (lockPool) releaseLedgerLock = await holdLedgerSweepLock(lockPool); });
after(async () => { await releaseLedgerLock?.(); await lockPool?.end(); });

const RUN = `lca${process.pid}x${Date.now().toString(36)}`;
let seq = 0;
const next = () => `${RUN}_${++seq}`;
type Payload = Record<string, unknown>;
type SendOpts = { owed: true; onLate: (o: string) => void; current?: () => Promise<Payload | null> };

/** A fake stream-api with stream-api's own durable dedup: a spendId is credited once, whatever is
 *  re-sent (money.js makeRecordSupport, support_events.event_id unique). `answer` decides the reply;
 *  "lost" credits it and then the answer never arrives (unconfirmed), as a restart mid-reply. */
function streamApi(answer: (p: Payload) => string = () => "delivered") {
  const sent: Payload[] = [];
  const credited = new Map<string, number>();
  return {
    sent, credited,
    send: async (p: Payload) => {
      sent.push(p);
      const a = answer(p);
      const sid = String(p.spendId);
      if (a === "delivered" || a === "lost") credited.set(sid, (credited.get(sid) ?? 0) + (credited.has(sid) ? 0 : 1));
      return a === "lost" ? "unconfirmed" : a;
    },
  };
}
const noCredits = { recordTipCredit: async () => {} } as never;
const guest = async () => ({ username: "unused", usernameColor: null, usernameStyle: null });
/** Resolves to "done" if `p` settles within `ms`, else "waiting". */
const within = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => "done" as const, () => "done" as const), new Promise<"waiting">((r) => setTimeout(() => r("waiting"), ms))]);

test("task 108: owed-credit actions, sends that read the row now, and the erase lock", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 8 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.ledger_credits WHERE spend_id LIKE $1`, [`%${RUN}%`]);
    await pool.query(`DELETE FROM site.donations WHERE external_id LIKE $1`, [`%${RUN}%`]);
    await pool.query(`DELETE FROM site.account_deletions WHERE matrix_id LIKE $1`, [`%${RUN}%`]).catch(() => {});
    await pool.query(`DELETE FROM site.coin_ledger WHERE matrix_id LIKE $1`, [`%${RUN}%`]);
    await pool.query(`DELETE FROM site.coin_wallets WHERE matrix_id LIKE $1`, [`%${RUN}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`%${RUN}%`]);
  };
  await clean();
  const realFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = realFetch; await clean(); await pool.end(); });

  const person = async (name: string) => {
    const id = `@${next()}-${name.toLowerCase().replace(/\W+/g, "")}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [id, name]);
    return id;
  };
  const put = async (spendId: string, payload: Payload, state: "owed" | "refused" = "owed", kind = "donation", paidAt = new Date()) => {
    await pool.query(
      `INSERT INTO site.ledger_credits (spend_id, kind, payload, amount_cents, currency, paid_at, next_attempt_at, refused_at, last_outcome, attempts)
       VALUES ($1, $2, $3::jsonb, 500, 'usd', $4, now() + interval '1 day', CASE WHEN $5 = 'refused' THEN now() END, CASE WHEN $5 = 'refused' THEN 'refused_400' END, 1)`,
      [spendId, kind, JSON.stringify({ ...payload, spendId, kind }), paidAt, state]);
  };
  const tipFor = (who: string, name: string, message = "words of theirs") => ({
    donor: name, donorMatrixId: who, payerMatrixId: null, tipIdentity: "account", anonymous: false,
    usernameColor: "#ff0000", usernameStyle: null, amount: 500, currency: "usd", message,
  });
  const row = async (spendId: string) => (await pool.query<{
    payload: Payload | null; delivered_at: Date | null; refused_at: Date | null; settled_at: Date | null; settled_by: string | null;
    last_outcome: string | null; next_attempt_at: Date; amount_cents: number; currency: string; kind: string;
  }>(`SELECT payload, delivered_at, refused_at, settled_at, settled_by, last_outcome, next_attempt_at, amount_cents, currency, kind
        FROM site.ledger_credits WHERE spend_id = $1`, [spendId])).rows[0];
  const due = (spendId: string) => pool.query(`UPDATE site.ledger_credits SET next_attempt_at = now() - interval '1 second' WHERE spend_id = $1`, [spendId]);
  const erase = async (who: string) => {
    const c: PoolClient = await pool.connect();
    try { await c.query("BEGIN"); await eraseSiteData(c as never, who); await c.query("COMMIT"); }
    catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  };
  /** An erase whose transaction is held open until `commit()`. */
  const openErase = async (who: string) => {
    const c: PoolClient = await pool.connect();
    await c.query("BEGIN");
    const work = eraseSiteData(c as never, who);
    return {
      work,
      commit: async () => { await work; await c.query("COMMIT"); c.release(); },
      abort: async () => { await work.catch(() => {}); await c.query("ROLLBACK").catch(() => {}); c.release(); },
    };
  };
  const noTrace = (p: Payload | null | undefined, words: string[]) => {
    const s = JSON.stringify(p ?? {});
    for (const w of words) assert.ok(!s.includes(w), `"${w}" is still in ${s}`);
  };
  const session = (id: string, meta: Record<string, string>): Stripe.Checkout.Session => ({
    id, object: "checkout.session", mode: "payment", payment_status: "paid", status: "complete",
    amount_total: 500, currency: "usd", payment_intent: `pi_${id}`, metadata: { kind: "donation", ...meta },
  }) as unknown as Stripe.Checkout.Session;
  const donationRow = async (sessionId: string) => (await pool.query<{ display_name: string | null; message: string | null; anonymous: boolean; matrix_id: string | null }>(
    `SELECT display_name, message, anonymous, matrix_id FROM site.donations WHERE stripe_session_id = $1`, [sessionId])).rows[0];

  // ── 1. A refused credit: Send again, or Settled by hand ──────────────────────────────────────────

  await t.test("1. Send again: the stored payload, exactly as the sweep sends it, the same spendId; delivered once", async () => {
    const api = streamApi();
    const ledger = createLedgerCredits({ pool, send: api.send });
    const a = `donation:cs_${next()}`, b = `donation:cs_${next()}`;
    const paid = new Date(Date.now() - QUIET_AFTER_MS - 60_000); // a late one: the sweep sends it quiet
    await put(a, tipFor("@x:site.test", "Typed"), "refused", "donation", paid);
    await put(b, tipFor("@x:site.test", "Typed"), "owed", "donation", paid);
    const r = await ledger.resend(a);
    assert.deepEqual(r, { ok: true, outcome: "delivered" });
    await due(b);
    await ledger.sweep();
    const viaResend = api.sent.find((p) => p.spendId === a)!, viaSweep = api.sent.find((p) => p.spendId === b)!;
    assert.deepEqual({ ...viaResend, spendId: "x" }, { ...viaSweep, spendId: "x" }, "the same body a sweep sends (quiet and paidAt included)");
    assert.equal(viaResend.quiet, true);
    const after = await row(a);
    assert.ok(after?.delivered_at && !after.refused_at && after.payload === null, "delivered, no longer refused, payload dropped");
    assert.equal((await ledger.listOwed()).some((o) => o.spendId === a), false, "out of the owed box");
    assert.deepEqual(await ledger.resend(a), { ok: false, now: "delivered" }, "a second press is told what is true now");
    assert.equal(api.sent.filter((p) => p.spendId === a).length, 1);
  });

  await t.test("1. Send again refused again: listed again, with what stream-api answered", async () => {
    const api = streamApi(() => "refused_422");
    const ledger = createLedgerCredits({ pool, send: api.send });
    const a = `donation:cs_${next()}`;
    await put(a, tipFor("@x:site.test", "Typed"), "refused");
    assert.deepEqual(await ledger.resend(a), { ok: true, outcome: "refused_422" });
    const after = await row(a);
    assert.ok(after?.refused_at && !after.delivered_at && after.payload, "refused again, payload kept");
    const listed = (await ledger.listOwed()).find((o) => o.spendId === a);
    assert.equal(listed?.state, "refused");
    assert.equal(listed?.lastOutcome, "refused_422");
  });

  await t.test("1. Send again: a double click sends once; the second is told it is on its way", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const api = streamApi();
    const ledger = createLedgerCredits({ pool, send: async (p) => { await gate; return api.send(p); } });
    const a = `donation:cs_${next()}`;
    await put(a, tipFor("@x:site.test", "Typed"), "refused");
    const first = ledger.resend(a);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await ledger.resend(a), { ok: false, now: "owed" }, "the second press: not refused any more, on its way");
    assert.equal((await ledger.settleByHand(a, "@admin2:site.test")).ok, false, "nor can it be settled while it is sent");
    release();
    assert.deepEqual(await first, { ok: true, outcome: "delivered" });
    assert.equal(api.sent.length, 1);
    assert.equal((await row(a))?.settled_at, null);
  });

  await t.test("1. two admins at once: Send again and Settled by hand — one wins, the other is told", async () => {
    for (let i = 0; i < 6; i++) {
      const api = streamApi();
      const ledger = createLedgerCredits({ pool, send: api.send });
      const a = `donation:cs_${next()}`;
      await put(a, tipFor("@x:site.test", "Typed"), "refused");
      const [r, s] = await Promise.all([ledger.resend(a), ledger.settleByHand(a, "@admin:site.test")]);
      assert.equal(Number(r.ok) + Number(s.ok), 1, `exactly one wins (${JSON.stringify([r, s])})`);
      const after = await row(a);
      if (r.ok) { assert.ok(after?.delivered_at && !after.settled_at); assert.equal((s as { now: string }).now === "owed" || (s as { now: string }).now === "delivered", true); }
      else { assert.ok(after?.settled_at && !after.delivered_at); assert.equal((r as { now: string }).now, "settled"); assert.equal(api.sent.length, 0); }
      const [s1, s2] = await Promise.all([ledger.settleByHand(`${a}`, "@a1:site.test"), ledger.settleByHand(a, "@a2:site.test")]);
      if (!r.ok) assert.ok(!s1.ok && !s2.ok, "already settled: both told");
    }
    const a = `donation:cs_${next()}`;
    await put(a, tipFor("@x:site.test", "Typed"), "refused");
    const ledger = createLedgerCredits({ pool, send: streamApi().send });
    const both = await Promise.all([ledger.settleByHand(a, "@a1:site.test"), ledger.settleByHand(a, "@a2:site.test")]);
    assert.equal(both.filter((x) => x.ok).length, 1, "a double click on Settled by hand settles once");
    assert.deepEqual(both.find((x) => !x.ok), { ok: false, now: "settled" });
  });

  await t.test("1. Settled by hand: not a delivery, out of the box, in the history, and never sent again by any path", async () => {
    const api = streamApi(() => "refused_400");
    const ledger = createLedgerCredits({ pool, send: api.send });
    const r = createDonationRecorder({ pool, credits: noCredits, getChatIdentity: guest, ledger });
    const id = `cs_${next()}`;
    await r.recordDonation(session(id, { display_name: "A Tipper", message: "hello" }), new Date());
    const spendId = `donation:${id}`;
    assert.ok((await row(spendId))?.refused_at, "refused by stream-api");
    assert.deepEqual(await ledger.settleByHand(spendId, "@boss:site.test"), { ok: true });
    const after = await row(spendId);
    assert.ok(after?.settled_at, "settled when");
    assert.equal(after?.settled_by, "@boss:site.test", "settled by whom");
    assert.equal(after?.delivered_at, null, "NEVER marked delivered");
    assert.ok(after?.refused_at, "still the refusal it was");
    assert.equal(after?.payload, null, "the names and message are not kept: nothing will send it");
    assert.deepEqual([after?.amount_cents, after?.currency, after?.kind], [500, "usd", "donation"], "the money columns stay");
    assert.equal((await ledger.listOwed()).some((o) => o.spendId === spendId), false, "out of the owed box");
    const hist = (await ledger.listSettled({ before: null, limit: 50 })).find((x) => x.spendId === spendId);
    assert.ok(hist, "readable in the history");
    assert.equal(hist?.settledBy, "@boss:site.test");
    assert.equal(hist?.amountCents, 500);
    const before = api.sent.length;
    await due(spendId);
    await ledger.sweep();
    await ledger.settle(spendId); // a redelivery's path
    await r.recordDonation(session(id, { display_name: "A Tipper", message: "hello" }), new Date()); // Stripe redelivers
    assert.deepEqual(await ledger.resend(spendId), { ok: false, now: "settled" });
    assert.equal(api.sent.length, before, "no path sent it again");
    assert.ok((await row(spendId))?.settled_at && !(await row(spendId))?.delivered_at);
  });

  await t.test("1. a row that is not refused is not touched by either action", async () => {
    const api = streamApi();
    const ledger = createLedgerCredits({ pool, send: api.send });
    const owed = `donation:cs_${next()}`;
    await put(owed, tipFor("@x:site.test", "Typed"), "owed");
    const before = await row(owed);
    assert.deepEqual(await ledger.resend(owed), { ok: false, now: "owed" });
    assert.deepEqual(await ledger.settleByHand(owed, "@boss:site.test"), { ok: false, now: "owed" });
    const after = await row(owed);
    assert.deepEqual(after, before, "an owed row: untouched");
    assert.deepEqual(await ledger.resend(`donation:cs_${next()}`), { ok: false, now: "missing" });
    assert.equal(api.sent.length, 0);
  });

  await t.test("1. restart + retry: a credit sent twice lands once", async () => {
    // Send again, stream-api credits it and the answer is lost (a restart mid-reply): the row is
    // owed again, a NEW process's sweep re-sends it, stream-api's dedup answers delivered, one credit.
    const api = streamApi((p) => (api.sent.filter((x) => x.spendId === p.spendId).length === 1 ? "lost" : "delivered"));
    const a = `donation:cs_${next()}`;
    await put(a, tipFor("@x:site.test", "Typed"), "refused");
    assert.deepEqual(await createLedgerCredits({ pool, send: api.send }).resend(a), { ok: true, outcome: "unconfirmed" });
    assert.ok(!(await row(a))?.refused_at && !(await row(a))?.delivered_at, "owed again, backed off");
    const restarted = createLedgerCredits({ pool, send: api.send });
    await due(a);
    await restarted.sweep();
    assert.equal(api.sent.filter((p) => p.spendId === a).length, 2, "sent twice");
    assert.equal(api.credited.get(a), 1, "credited once");
    assert.ok((await row(a))?.delivered_at);

    // The process dies between Send again's claim and its send: the row is owed, not refused, and is
    // not sent by a sweep at once (it is the pressed send's), then the sweep finishes it — once.
    const b = `donation:cs_${next()}`;
    await put(b, tipFor("@x:site.test", "Typed"), "refused");
    await due(b); // a refused row keeps whatever next try it had: long past, often
    const dying = createLedgerCredits({ pool, send: () => new Promise<string>(() => {}) }); // never answers: dead
    void dying.resend(b);
    await new Promise((r) => setTimeout(r, 200));
    const fresh = streamApi();
    const next2 = createLedgerCredits({ pool, send: fresh.send });
    await next2.sweep();
    assert.equal(fresh.sent.filter((p) => p.spendId === b).length, 0, "the claim holds it off the sweep for its grace");
    await due(b);
    await next2.sweep();
    await next2.sweep();
    assert.equal(fresh.sent.filter((p) => p.spendId === b).length, 1, "then the sweep sends it, once");
    assert.ok((await row(b))?.delivered_at);
  });

  await t.test("1. the erase on a refused and on a settled row: identity gone, money kept, state kept", async () => {
    const me = await person("Casey Refused");
    const api = streamApi();
    const ledger = createLedgerCredits({ pool, send: api.send });
    const refused = `donation:cs_${next()}`, settled = `donation:cs_${next()}`;
    await put(refused, tipFor(me, "Casey Refused"), "refused");
    await put(settled, tipFor(me, "Casey Refused"), "refused");
    assert.equal((await ledger.settleByHand(settled, "@boss:site.test")).ok, true);
    await erase(me);
    const r1 = await row(refused), r2 = await row(settled);
    assert.ok(r1?.refused_at && !r1.delivered_at, "the refused row is still refused");
    noTrace(r1?.payload, [me, "Casey Refused", "words of theirs"]);
    assert.equal(r1?.payload?.amount, 500);
    assert.ok(r2?.settled_at && r2.refused_at && !r2.delivered_at && r2.payload === null, "the settled row is still settled");
    assert.equal(r2?.amount_cents, 500);
    assert.deepEqual(await ledger.resend(refused), { ok: true, outcome: "delivered" });
    noTrace(api.sent[0], [me, "Casey Refused", "words of theirs"]);
    assert.equal(api.sent[0]!.donor, "Anonymous");
  });

  // ── 2. Every attempt sends what the row holds now ────────────────────────────────────────────────

  /** The real broadcastChatEvent over a stubbed fetch; `onSleep` runs inside each back-off. */
  const realSend = (onSleep: (ms: number) => Promise<void>) =>
    (p: Payload, o: SendOpts) => broadcastChatEvent(p as never, { ...o, sleep: onSleep } as never);
  const bodies: Payload[] = [];
  const stub = (answer: (n: number) => Promise<Response>) => {
    bodies.length = 0;
    (globalThis as { fetch: unknown }).fetch = async (_u: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return answer(bodies.length);
    };
  };
  const ok = () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));

  await t.test("2. the inline retry after an erase carries no name (was: the payload read at the start)", async () => {
    const me = await person("Casey Inline");
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor(me, "Casey Inline"));
    let erased = false;
    stub(async (n) => { if (n === 1) throw new TypeError("fetch failed"); return ok(); });
    const ledger = createLedgerCredits({ pool, send: realSend(async () => { if (!erased) { erased = true; await erase(me); } }) as never });
    await ledger.settle(sid);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0]!.donorMatrixId, me, "the first attempt, before the erase, wore the account");
    noTrace(bodies[1], [me, "Casey Inline", "words of theirs"]);
    assert.equal(bodies[1]!.spendId, sid, "the same spendId");
    assert.equal(bodies[1]!.amount, 500, "the money unchanged");
    assert.ok((await row(sid))?.delivered_at);
  });

  await t.test("2. the timeout's immediate retry after an erase carries no name", async () => {
    const me = await person("Casey Timeout");
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor(me, "Casey Timeout"));
    stub(async (n) => { if (n === 1) { await erase(me); throw new DOMException("timed out", "TimeoutError"); } return ok(); });
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {}) as never });
    await ledger.settle(sid);
    assert.equal(bodies.length, 2);
    noTrace(bodies[1], [me, "Casey Timeout", "words of theirs"]);
  });

  await t.test("2. the in-flight follow-up after an erase carries no name (was: up to five minutes of the old body)", async () => {
    const me = await person("Casey Followup");
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor(me, "Casey Followup"));
    stub(async (n) => (n === 1 ? new Response(JSON.stringify({ error: "in_flight" }), { status: 409 }) : ok()));
    let erased = false;
    const ledger = createLedgerCredits({ pool, send: realSend(async () => { if (!erased) { erased = true; await erase(me); } }) as never });
    await ledger.settle(sid);
    const until = Date.now() + 5000;
    while (!(await row(sid))?.delivered_at && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.ok((await row(sid))?.delivered_at, "the follow-up landed it");
    assert.equal(bodies.length, 2);
    noTrace(bodies[1], [me, "Casey Followup", "words of theirs"]);
  });

  await t.test("2. a row a sweep has claimed, erased before its turn, goes out with no name", async () => {
    // Two rows of the same payer, claimed by one sweep. The erase lands while the first of them to go
    // out is being sent — whichever that is (review S1: the claim's order is not the test's to assume) —
    // and the other one, sent after it from the same claim, carries no name.
    const me = await person("Casey Claimed");
    const a = `donation:cs_${next()}`, b = `donation:cs_${next()}`;
    await put(a, tipFor(me, "Casey Claimed"));
    await put(b, tipFor(me, "Casey Claimed"));
    await due(a);
    await due(b);
    const ours = (x: Payload) => x.spendId === a || x.spendId === b;
    let erased = false;
    stub(async () => { if (!erased && ours(bodies[bodies.length - 1]!)) { erased = true; await erase(me); } return ok(); });
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {}) as never });
    await ledger.sweep(500);
    const mine = bodies.filter(ours);
    assert.equal(mine.length, 2, "both claimed rows were sent");
    assert.equal(mine[0]!.donorMatrixId, me, "the one sent while the erase landed still wore the account");
    noTrace(mine[1], [me, "Casey Claimed", "words of theirs"]);
  });

  await t.test("2. the sweep sends what it claimed oldest-owed first", async () => {
    // Written newest first, so the table's own order is the reverse of the owed order; and their
    // next tries in yet another order. The sweep sends by when each credit was first owed.
    const ids = [0, 1, 2, 3, 4].map(() => `donation:cs_${next()}`);
    for (const [i, id] of [...ids.entries()].reverse()) {
      await put(id, tipFor("@x:site.test", "Typed"));
      await pool.query(`UPDATE site.ledger_credits SET created_at = now() - make_interval(mins => 50 - $2::int),
          next_attempt_at = now() - make_interval(secs => 1 + (($2::int * 3) % 5)) WHERE spend_id = $1`, [id, i]);
    }
    const api = streamApi();
    await createLedgerCredits({ pool, send: api.send }).sweep(500);
    assert.deepEqual(api.sent.map((p) => p.spendId).filter((x) => ids.includes(String(x))), ids, "oldest owed first");
  });

  // ── After the review ──────────────────────────────────────────────────────────────────────────

  await t.test("review L1: a row another path marked refused between two attempts is not sent again", async () => {
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor("@x:site.test", "Typed"));
    stub(async () => { throw new TypeError("fetch failed"); }); // stream-api unreachable: the inline retry follows
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {
      await pool.query(`UPDATE site.ledger_credits SET refused_at = now(), last_outcome = 'refused_400' WHERE spend_id = $1`, [sid]);
    }) as never });
    await ledger.settle(sid);
    assert.equal(bodies.length, 1, "one attempt, then stopped: the row is refused now");
    const r = await row(sid);
    assert.ok(r?.refused_at, "the refusal stands");
    assert.equal(r?.last_outcome, "refused_400", "and nothing of the stopped send was written over it");
  });

  await t.test("review L2: a delivery that lands after Settled by hand is recorded as both, said loudly, and shown", async () => {
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor("@x:site.test", "Typed"));
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {}) as never });
    // The send reads the row (owed) and is in flight; meanwhile another path marks it refused and an
    // admin settles it by hand; then stream-api's answer arrives: it took the credit.
    stub(async () => {
      await pool.query(`UPDATE site.ledger_credits SET refused_at = now(), last_outcome = 'refused_400' WHERE spend_id = $1`, [sid]);
      assert.deepEqual(await ledger.settleByHand(sid, "@boss:site.test"), { ok: true });
      return ok();
    });
    const said: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
    try { await ledger.settle(sid); } finally { console.error = was; }
    const r = await row(sid);
    assert.ok(r?.settled_at && r.settled_by === "@boss:site.test", "the admin's mark stands");
    assert.ok(r?.delivered_at, "and the delivery is recorded: stream-api did credit it");
    assert.ok(!said.some((l) => /could not mark|stays owed/.test(l)), `no statement ran into the CHECK: ${said.join(" | ")}`);
    assert.ok(said.some((l) => /settled by hand/i.test(l) && /twice/.test(l) && l.includes(sid)), `the line says what happened: ${said.join(" | ")}`);
    const hist = (await ledger.listSettled({ before: null, limit: 500 })).find((x) => x.spendId === sid);
    assert.ok(hist?.deliveredAt, "the Payment history shows it was delivered too");
  });

  await t.test("lead 6: a credit with no row is not sent (nothing is owed)", async () => {
    stub(async () => ok());
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {}) as never });
    const out = await ledger.deliver({ spendId: `donation:cs_${next()}`, payload: { kind: "donation", spendId: "x", amount: 500 } as never, paidAt: new Date() });
    assert.equal(bodies.length, 0, "nothing sent");
    assert.equal(out, "superseded");
  });

  await t.test("lead 9: an ANONYMOUS tip's words leave an owed credit with the erase (found through the payment row)", async () => {
    const me = await person("Casey Quiet");
    const api = streamApi(() => "undelivered"); // stays owed: what is stored is what is checked
    const ledger = createLedgerCredits({ pool, send: api.send });
    const r = createDonationRecorder({ pool, credits: noCredits, getChatIdentity: guest, ledger });
    const card = `cs_${next()}`;
    await r.recordDonation(session(card, { matrix_id: me, anonymous: "1", message: "quiet secret words" }), new Date());
    // The same through PayPal: an anonymous order of theirs, captured.
    const fx = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "paypal", "payment.capture.completed.json"), "utf8"));
    const order = `ord-${next()}`;
    await pool.query(`INSERT INTO site.donations (provider, external_id, matrix_id, display_name, message, amount_cents, currency, status, anonymous)
      VALUES ('paypal', $1, $2, NULL, 'paypal quiet words', 5700, 'usd', 'pending', true)`, [order, me]);
    fx.resource.custom_id = order;
    fx.resource.id = `CAP${next()}`;
    await createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: guest, ledger }).onCaptureCompleted(fx);
    const cardRow = `donation:${card}`, ppRow = `donation:paypal:${fx.resource.id}`;
    assert.equal((await row(cardRow))?.payload?.message, "quiet secret words", "owed with the words, no account on it");
    assert.equal((await row(ppRow))?.payload?.message, "paypal quiet words");
    await erase(me);
    noTrace((await row(cardRow))?.payload, ["quiet secret words"]);
    noTrace((await row(ppRow))?.payload, ["paypal quiet words"]);
    assert.equal((await row(cardRow))?.payload?.amount, 500, "the money stays");
  });

  await t.test("lead 10: a card tip for an account already deleted credits no points to it; the money record and the bar still get it", async () => {
    const me = await person("Casey Gone");
    await erase(me);
    const credits = createMoneyCredits({ pool });
    const api = streamApi();
    const r = createDonationRecorder({ pool, credits, getChatIdentity: guest, ledger: createLedgerCredits({ pool, send: api.send }) });
    const id = `cs_${next()}`;
    await r.recordDonation(session(id, { matrix_id: me, display_name: "Casey Gone", message: "late words" }), new Date());
    const coins = (await pool.query(`SELECT count(*)::int AS n FROM site.coin_ledger WHERE matrix_id = $1 AND kind = 'tip'`, [me])).rows[0].n;
    const bal = Number((await pool.query(`SELECT balance FROM site.coin_wallets WHERE matrix_id = $1`, [me])).rows[0]?.balance ?? 0);
    assert.deepEqual([coins, bal], [0, 0], "no points written to the deleted account");
    const d = await donationRow(id);
    assert.ok(d && d.matrix_id === me && d.anonymous && d.display_name === null && d.message === null, "the money record kept, as the deletion keeps it");
    assert.equal(api.sent.length, 1);
    assert.equal(api.sent[0]!.amount, 500, "the bar still gets the money");
    noTrace(api.sent[0], [me, "Casey Gone", "late words"]);

    // In the same instant as the deletion: the erase holds its lock (its forfeit already done), the
    // tip's points wait for it, then see the account gone.
    const me2 = await person("Casey Gone Two");
    const e = await openErase(me2);
    await e.work;
    const id2 = `cs_${next()}`;
    const tip = r.recordDonation(session(id2, { matrix_id: me2, display_name: "Casey Gone Two" }), new Date());
    let order: string;
    try { order = await within(tip, 800); } finally { await e.commit(); }
    await tip;
    assert.equal(order, "waiting", "the points credit waits for the deletion's lock");
    const bal2 = Number((await pool.query(`SELECT balance FROM site.coin_wallets WHERE matrix_id = $1`, [me2])).rows[0]?.balance ?? 0);
    assert.equal(bal2, 0, "no balance comes back after the forfeit");
  });

  await t.test("lead 8 (web): while a deletion is in progress every send goes out without the person; a failed one, and its retry", async () => {
    const me = await person("Casey Deleting");
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor(me, "Casey Deleting"), "refused");
    stub(async () => new Response(JSON.stringify({ error: "x" }), { status: 422 })); // refused again: stays, as stored
    const ledger = createLedgerCredits({ pool, send: realSend(async () => {}) as never });
    const attempt = await startAttempt(me, pool);
    assert.ok(typeof attempt === "string");
    await ledger.resend(sid);
    noTrace(bodies[0], [me, "Casey Deleting", "words of theirs"]);
    assert.equal((await row(sid))?.payload?.donorMatrixId, me, "the stored row is the site erase's to edit, not a send's");
    // The deletion fails half-way (the stream erase did not answer): the person still exists.
    await endAttempt(me, attempt as string, "failed:stream", pool);
    bodies.length = 0;
    await ledger.resend(sid);
    assert.equal(bodies[0]!.donorMatrixId, me, "after a failed deletion the person's own credit wears them again");
    // They press Delete again: a new attempt, the same rule.
    const again = await startAttempt(me, pool);
    assert.ok(typeof again === "string");
    bodies.length = 0;
    await ledger.resend(sid);
    noTrace(bodies[0], [me, "Casey Deleting", "words of theirs"]);
    await endAttempt(me, again as string, "failed:test", pool);
  });

  await t.test("fix round 2: a credit stream-api answered busy is due again a minute on (the sweep sends it within three), not on the outage back-off", async () => {
    const sid = `donation:cs_${next()}`;
    await put(sid, tipFor("@x:site.test", "Typed"));
    const ledger = createLedgerCredits({ pool, send: streamApi(() => "busy").send });
    await ledger.settle(sid);
    const r = (await pool.query<{ attempts: number; next_in: number; last_outcome: string; delivered_at: Date | null; refused_at: Date | null }>(
      `SELECT attempts, extract(epoch FROM next_attempt_at - now())::int AS next_in, last_outcome, delivered_at, refused_at
         FROM site.ledger_credits WHERE spend_id = $1`, [sid])).rows[0]!;
    assert.equal(r.last_outcome, "busy");
    assert.ok(!r.delivered_at && !r.refused_at, "still owed");
    assert.ok(r.next_in > 30 && r.next_in <= 60, `due again a minute on (next try in ${r.next_in} s)`);
    assert.equal(r.attempts, 1, "a busy lock is no outage: the back-off does not grow (put() wrote attempts = 1)");
  });

  // ── 3. A payment in the same instant as its payer's deletion ─────────────────────────────────────

  await t.test("3. card tip, the erase first: the tip waits for it, then is recorded with no name", async () => {
    const me = await person("Casey Racer");
    const api = streamApi();
    const ledger = createLedgerCredits({ pool, send: api.send });
    const r = createDonationRecorder({ pool, credits: noCredits, ledger,
      getChatIdentity: async () => ({ username: "Casey Racer", usernameColor: "#ff0000", usernameStyle: null }) });
    const id = `cs_${next()}`;
    const e = await openErase(me);
    await e.work;
    const tip = r.recordDonation(session(id, { matrix_id: me, display_name: "Casey Racer", message: "my words" }), new Date());
    try {
      assert.equal(await within(tip, 800), "waiting", "the tip waits for the deletion's lock");
    } finally { await e.commit(); }
    await tip;
    const d = await donationRow(id);
    assert.deepEqual([d?.display_name, d?.message, d?.anonymous], [null, null, true], "the donations row: no name, no message");
    assert.equal(d?.matrix_id, me, "the payer kept for refunds, as the erase keeps it");
    assert.equal(api.sent.length, 1);
    noTrace(api.sent[0], [me, "Casey Racer", "my words"]);
  });

  await t.test("3. card tip, the tip first: the erase waits for it, then takes the name off both", async () => {
    const me = await person("Casey First");
    const api = streamApi(() => "undelivered"); // stays owed, so what is stored is what is checked
    const real = createLedgerCredits({ pool, send: api.send });
    let reached!: () => void, release!: () => void;
    const atOwe = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const held = { ...real, owe: async (db: never, c: never) => { const out = await real.owe(db, c); reached(); await gate; return out; } };
    const r = createDonationRecorder({ pool, credits: noCredits, ledger: held as never,
      getChatIdentity: async () => ({ username: "Casey First", usernameColor: "#ff0000", usernameStyle: null }) });
    const id = `cs_${next()}`;
    const tip = r.recordDonation(session(id, { matrix_id: me, display_name: "Casey First", message: "first words" }), new Date());
    await atOwe;
    const e = await openErase(me);
    let order: string;
    try {
      order = await within(e.work, 800);
    } finally { release(); await tip.catch(() => {}); await e.commit(); }
    assert.equal(order, "waiting", "the erase waits for the tip's transaction");
    await tip;
    const d = await donationRow(id);
    assert.deepEqual([d?.display_name, d?.message, d?.anonymous], [null, null, true]);
    const stored = await row(`donation:${id}`);
    assert.ok(stored?.payload, "still owed");
    noTrace(stored?.payload, [me, "Casey First", "first words"]);
  });

  await t.test("3. a sub month (owed on the pool), the erase first: it waits, then goes out with no name", async () => {
    const me = await person("Casey Sub");
    const api = streamApi();
    const credit = createPaidInvoiceCredit({ ledger: createLedgerCredits({ pool, send: api.send }),
      getChatIdentity: async () => ({ username: "Casey Sub", usernameColor: "#00ff00", usernameStyle: null }) });
    const e = await openErase(me);
    await e.work;
    const sid = `sub:sub_${next()}`;
    const p = credit({ spendId: sid, matrixId: me, amount: 500, currency: "usd", months: 2 } as never, "Supporter", new Date());
    try {
      assert.equal(await within(p, 800), "waiting", "the sub's owe waits for the deletion's lock");
    } finally { await e.commit(); }
    await p;
    assert.equal(api.sent.length, 1);
    noTrace(api.sent[0], [me, "Casey Sub"]);
  });

  await t.test("3. PayPal tip (its UPDATE row-locks): both orders serialise, no deadlock, no name left", async () => {
    const fx0 = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "paypal", "payment.capture.completed.json"), "utf8"));
    const capture = async (me: string, name: string) => {
      const order = `ord-${next()}`;
      await pool.query(`INSERT INTO site.donations (provider, external_id, matrix_id, display_name, message, amount_cents, currency, status)
        VALUES ('paypal', $1, $2, $3, 'paypal words', 5700, 'usd', 'pending')`, [order, me, name]);
      const fx = structuredClone(fx0);
      fx.resource.custom_id = order;
      fx.resource.id = `CAP${next()}`;
      return { fx, order, spendId: `donation:paypal:${fx.resource.id}` };
    };
    const look = (name: string) => async () => ({ username: name, usernameColor: "#0000ff", usernameStyle: null });

    // The erase first.
    const a = await person("Casey PayPal");
    const ca = await capture(a, "Casey PayPal");
    const apiA = streamApi(() => "undelivered");
    const hA = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: look("Casey PayPal"), ledger: createLedgerCredits({ pool, send: apiA.send }) });
    const e = await openErase(a);
    await e.work;
    const pa = hA.onCaptureCompleted(ca.fx);
    try { assert.equal(await within(pa, 800), "waiting"); } finally { await e.commit(); }
    await pa;
    noTrace((await row(ca.spendId))?.payload, [a, "Casey PayPal", "paypal words"]);

    // The capture first (held inside its transaction, after the owe).
    const b = await person("Casey PayPal Two");
    const cb = await capture(b, "Casey PayPal Two");
    const real = createLedgerCredits({ pool, send: streamApi(() => "undelivered").send });
    let reached!: () => void, release!: () => void;
    const atOwe = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const held = { ...real, owe: async (db: never, c: never) => { const out = await real.owe(db, c); reached(); await gate; return out; } };
    const hB = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: look("Casey PayPal Two"), ledger: held as never });
    const pb = hB.onCaptureCompleted(cb.fx);
    await atOwe;
    const e2 = await openErase(b);
    let order: string;
    try { order = await within(e2.work, 800); } finally { release(); await pb.catch(() => {}); await e2.commit(); }
    assert.equal(order, "waiting");
    await pb;
    noTrace((await row(cb.spendId))?.payload, [b, "Casey PayPal Two", "paypal words"]);
    const d = (await pool.query(`SELECT display_name, message FROM site.donations WHERE external_id = $1`, [cb.order])).rows[0];
    assert.deepEqual([d.display_name, d.message], [null, null]);

    // The capture between its UPDATE (the row's lock held) and its owe, the erase arriving then: the
    // capture took the deletion's lock BEFORE its UPDATE, so the erase waits on it — never the cycle
    // "capture holds the row and waits for the lock, the erase holds the lock and waits for the row".
    const c = await person("Casey PayPal Three");
    const cc = await capture(c, "Casey PayPal Three");
    const realC = createLedgerCredits({ pool, send: streamApi(() => "undelivered").send });
    let reachedC!: () => void, releaseC!: () => void;
    const beforeOwe = new Promise<void>((r) => { reachedC = r; });
    const gateC = new Promise<void>((r) => { releaseC = r; });
    const heldC = { ...realC, owe: async (db: never, x: never) => { reachedC(); await gateC; return realC.owe(db, x); } };
    const hC = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: look("Casey PayPal Three"), ledger: heldC as never });
    const pc = hC.onCaptureCompleted(cc.fx);
    await beforeOwe;
    const e3 = await openErase(c);
    let orderC: string;
    try { orderC = await within(e3.work, 800); } finally { releaseC(); await Promise.allSettled([pc, e3.work]); await e3.commit().catch(() => {}); }
    await pc; // a deadlock aborts one of the two (40P01) and lands here or in the erase
    await e3.work;
    assert.equal(orderC, "waiting", "the erase waits for the capture's transaction");
    noTrace((await row(cc.spendId))?.payload, [c, "Casey PayPal Three", "paypal words"]);
  });
});
