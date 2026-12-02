// A recorded payment's support-ledger credit is OWED until stream-api has taken it (task 96).
//
// The credit (the POST to stream-api /chat/event that writes stream.support_events, moves the bar and
// fires the alert) used to be retried in this process's memory only. A process that died between
// "the payment is recorded" and "stream-api took it" lost the credit for good: Stripe's redelivery
// of the donation hit site.donations' ON CONFLICT and returned early, PayPal's hit the row's
// status, and nothing else knew a credit was owed. Now the credit is a site.ledger_credits row,
// written in the same transaction as the record that would otherwise hide it, marked delivered
// only on a 2xx, and re-sent (same payload, same spendId) by a redelivery or by the sweep.
//
// Against a REAL database (SQL_PARSE_DATABASE_URL; CI sets it, locally a throwaway replayed one),
// the REAL recorders (createDonationRecorder, createPaypalWebhookHandlers), and a fake stream-api
// (the `send` dependency, standing in for broadcastChatEvent). One real kill -9.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import type Stripe from "stripe";

const { createLedgerCredits, QUIET_AFTER_MS } = await import("./ledgerCredits.ts");
const { createDonationRecorder } = await import("./donationRecorder.ts");
const { createPaypalWebhookHandlers } = await import("./paypalWebhookHandlers.ts");

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The suites that put rows in site.ledger_credits run one at a time (a sweep claims every due row: task 113).
const { holdLedgerSweepLock } = await import("./fixtures/ledgerSweepLock.ts");
const lockPool = skip ? null : new Pool({ connectionString: DB_URL, max: 1 });
let releaseLedgerLock: (() => Promise<void>) | null = null;
before(async () => { if (lockPool) releaseLedgerLock = await holdLedgerSweepLock(lockPool); });
after(async () => { await releaseLedgerLock?.(); await lockPool?.end(); });

const RUN = `lc${process.pid}x${Date.now().toString(36)}`;
let seq = 0;
const next = () => `${RUN}_${++seq}`;

type Sent = Record<string, unknown>;
/** A fake stream-api: every body it was sent, answering `answer()` (an outcome of broadcastChatEvent). */
function stream(answer: () => string | Promise<string> = () => "delivered") {
  const sent: Sent[] = [];
  return { sent, send: async (p: Sent) => { sent.push(p); return answer(); } };
}

const noCredits = { recordTipCredit: async () => {} } as never;
const guest = async () => ({ username: "unused", usernameColor: null, usernameStyle: null });

/** A completed payment-mode donation session, as Stripe delivers it (a guest: no account). */
function session(id: string): Stripe.Checkout.Session {
  return {
    id, object: "checkout.session", mode: "payment", payment_status: "paid", status: "complete",
    amount_total: 500, currency: "usd", payment_intent: `pi_${id}`,
    metadata: { kind: "donation", display_name: "A Tipper", message: "hello" },
  } as unknown as Stripe.Checkout.Session;
}

test("a recorded payment's ledger credit", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 6 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.ledger_credits WHERE spend_id LIKE $1`, [`%${RUN}%`]);
    await pool.query(`DELETE FROM site.donations WHERE external_id LIKE $1`, [`%${RUN}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const row = async (spendId: string) => (await pool.query<{
    payload: Sent | null; delivered_at: Date | null; refused_at: Date | null; attempts: number; last_outcome: string | null; next_attempt_at: Date;
  }>(`SELECT payload, delivered_at, refused_at, attempts, last_outcome, next_attempt_at FROM site.ledger_credits WHERE spend_id = $1`, [spendId])).rows[0];
  const due = (spendId: string) => pool.query(`UPDATE site.ledger_credits SET next_attempt_at = now() - interval '1 second' WHERE spend_id = $1`, [spendId]);
  const donations = async (sessionId: string) => Number((await pool.query(`SELECT count(*) AS n FROM site.donations WHERE stripe_session_id = $1`, [sessionId])).rows[0].n);
  const recorderWith = (send: ReturnType<typeof stream>["send"]) => {
    const ledger = createLedgerCredits({ pool, send });
    return { ledger, ...createDonationRecorder({ pool, credits: noCredits, getChatIdentity: guest, ledger }) };
  };

  await t.test("the original path: one delivery, marked delivered, and a redelivery sends nothing more", async () => {
    const s = stream();
    const r = recorderWith(s.send);
    const id = `cs_${next()}`;
    await r.recordDonation(session(id), new Date());
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0]!.spendId, `donation:${id}`);
    assert.equal(s.sent[0]!.kind, "donation");
    assert.equal(s.sent[0]!.amount, 500);
    assert.equal(s.sent[0]!.quiet, undefined, "a credit on time celebrates");
    const after = await row(`donation:${id}`);
    assert.ok(after?.delivered_at, "marked delivered on the 2xx");
    assert.equal(after?.payload, null, "the names and the message are not kept once delivered");
    await r.recordDonation(session(id), new Date()); // Stripe redelivers
    assert.equal(s.sent.length, 1, "a delivered credit is never sent again");
    assert.equal(await donations(id), 1);
  });

  await t.test("restart: a redelivery after a credit that never reached stream-api delivers it (was: returned early, credit lost)", async () => {
    const down = stream(() => "undelivered");
    const id = `cs_${next()}`;
    await recorderWith(down.send).recordDonation(session(id), new Date());
    assert.equal(down.sent.length, 1);
    assert.equal((await row(`donation:${id}`))?.delivered_at, null, "not delivered: still owed");
    const up = stream();
    await recorderWith(up.send).recordDonation(session(id), new Date()); // Stripe's redelivery, stream-api back
    assert.equal(up.sent.length, 1, "the redelivery found the row recorded AND the credit owed — and sent it");
    assert.equal(up.sent[0]!.spendId, `donation:${id}`, "the same spendId: stream-api's ledger dedups on it");
    assert.ok((await row(`donation:${id}`))?.delivered_at);
    assert.equal(await donations(id), 1, "one donation row");
  });

  await t.test("restart: kill -9 between the row and the delivery, then a redelivery and a start (real process)", async () => {
    // A child process records the donation against this database and is SIGKILLed by its own
    // stream-api call — the row and the owed credit committed, no answer, no retry, no log line.
    const kill = async (id: string) => {
      const code = `
        import pg from "pg";
        const { createLedgerCredits } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "ledgerCredits.ts")).href)});
        const { createDonationRecorder } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "donationRecorder.ts")).href)});
        const pool = new pg.Pool({ connectionString: process.env.T96_DB });
        const ledger = createLedgerCredits({ pool, send: async () => { process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); } });
        const r = createDonationRecorder({ pool, credits: { recordTipCredit: async () => {} }, getChatIdentity: async () => null, ledger });
        await r.recordDonation(JSON.parse(process.env.T96_CS), new Date());
        console.log("survived");`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
        cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] as const,
        env: { PATH: process.env.PATH ?? "", T96_DB: DB_URL, T96_CS: JSON.stringify(session(id)), STREAM_API_URL: "http://stream-api.test" } as unknown as NodeJS.ProcessEnv,
      });
      let out = "";
      child.stdout.on("data", (d: Buffer) => { out += String(d); });
      child.stderr.on("data", (d: Buffer) => { out += String(d); });
      const signal = await new Promise<string | null>((res) => child.on("exit", (_c: number | null, sig: NodeJS.Signals | null) => res(sig)));
      assert.equal(signal, "SIGKILL", `the child must die by kill -9 mid-delivery, not finish: ${out}`);
    };

    const a = `cs_${next()}`;
    await kill(a);
    assert.equal(await donations(a), 1, "the donation row committed before the kill");
    const owed = await row(`donation:${a}`);
    assert.ok(owed && !owed.delivered_at && owed.payload, "the credit is owed, with what to send");
    const viaRedelivery = stream();
    await recorderWith(viaRedelivery.send).recordDonation(session(a), new Date());
    assert.equal(viaRedelivery.sent.length, 1, "Stripe's redelivery finishes it");
    assert.ok((await row(`donation:${a}`))?.delivered_at);

    const b = `cs_${next()}`;
    await kill(b);
    const viaStart = stream();
    const fresh = createLedgerCredits({ pool, send: viaStart.send }); // a new process
    await fresh.sweep();
    assert.equal(viaStart.sent.filter((p) => p.spendId === `donation:${b}`).length, 0, "within its grace the dead process's credit is not yet due");
    await due(`donation:${b}`);
    await fresh.sweep();
    assert.equal(viaStart.sent.filter((p) => p.spendId === `donation:${b}`).length, 1, "the sweep finishes what a dead process left");
    assert.ok((await row(`donation:${b}`))?.delivered_at);
  });

  await t.test("retry: stream-api down for an hour — owed, backed off, retried, landed once; a late credit is QUIET", async () => {
    let upNow = false;
    const s = stream(() => (upNow ? "delivered" : "undelivered"));
    const ledger = createLedgerCredits({ pool, send: s.send });
    const r = createDonationRecorder({ pool, credits: noCredits, getChatIdentity: guest, ledger });
    const id = `cs_${next()}`;
    const paid = new Date(Date.now() - QUIET_AFTER_MS - 60_000); // paid more than the quiet threshold ago
    await r.recordDonation(session(id), paid);
    const first = await row(`donation:${id}`);
    assert.equal(first?.last_outcome, "undelivered");
    assert.equal(first?.attempts, 1);
    assert.ok(first!.next_attempt_at.getTime() > Date.now(), "backed off, not hammered");
    await ledger.sweep();
    assert.equal(s.sent.length, 1, "not due yet");
    await due(`donation:${id}`);
    await ledger.sweep(); // still down
    assert.equal(s.sent.length, 2);
    assert.equal((await row(`donation:${id}`))?.attempts, 2);
    upNow = true;
    await due(`donation:${id}`);
    await ledger.sweep();
    assert.equal(s.sent.length, 3);
    assert.ok((await row(`donation:${id}`))?.delivered_at, "landed when stream-api came back");
    for (const p of s.sent) assert.equal(p.spendId, `donation:${id}`, "every attempt the same spendId");
    assert.equal(s.sent[2]!.quiet, true, "paid long ago: credited without an alert out of nowhere");
    assert.equal(s.sent[2]!.paidAt, paid.toISOString(), "with when it was paid, for the bar's history");
    await due(`donation:${id}`);
    await ledger.sweep();
    assert.equal(s.sent.length, 3, "a delivered credit is never swept again");
  });

  await t.test("retry: two web processes sweeping at once send each owed credit once", async () => {
    const ids = [`cs_${next()}`, `cs_${next()}`, `cs_${next()}`];
    const down = stream(() => "undelivered");
    for (const id of ids) await recorderWith(down.send).recordDonation(session(id), new Date());
    for (const id of ids) await due(`donation:${id}`);
    const slow = () => new Promise<string>((res) => setTimeout(() => res("delivered"), 30));
    const p1 = stream(slow), p2 = stream(slow);
    await Promise.all([createLedgerCredits({ pool, send: p1.send }).sweep(), createLedgerCredits({ pool, send: p2.send }).sweep()]);
    const all = [...p1.sent, ...p2.sent].map((p) => p.spendId).filter((x) => ids.some((id) => x === `donation:${id}`));
    assert.deepEqual([...all].sort(), ids.map((id) => `donation:${id}`).sort(), "each exactly once across both");
    // The sweep running twice in one process.
    const again = stream();
    const l = createLedgerCredits({ pool, send: again.send });
    await Promise.all([l.sweep(), l.sweep()]);
    assert.equal(again.sent.filter((p) => ids.some((id) => p.spendId === `donation:${id}`)).length, 0, "nothing left to send");
  });

  await t.test("a refusal (4xx) is final and shown; a 403 (stream-api mid-restart) is retried", async () => {
    const refused = `cs_${next()}`;
    await recorderWith(stream(() => "refused_400").send).recordDonation(session(refused), new Date());
    const r = await row(`donation:${refused}`);
    assert.ok(r?.refused_at, "refused: kept for a by-hand fix");
    assert.ok(r?.payload, "with what was sent");
    const retried = `cs_${next()}`;
    await recorderWith(stream(() => "refused_403").send).recordDonation(session(retried), new Date());
    assert.equal((await row(`donation:${retried}`))?.refused_at, null, "a 403 is not a judgment of the card");
    await due(`donation:${refused}`);
    await due(`donation:${retried}`);
    const s = stream();
    await createLedgerCredits({ pool, send: s.send }).sweep();
    assert.deepEqual(s.sent.map((p) => p.spendId).filter((x) => x === `donation:${refused}` || x === `donation:${retried}`), [`donation:${retried}`]);
    const owed = await createLedgerCredits({ pool }).listOwed();
    const shown = owed.find((o) => o.spendId === `donation:${refused}`);
    assert.ok(shown, "the Admin Panel's list carries a refused credit at once");
    assert.equal(shown!.state, "refused");
    assert.equal(shown!.amountCents, 500);
  });

  await t.test("the Admin Panel's list: a credit owed past its grace is shown with since when; an on-time one is not", async () => {
    const id = `cs_${next()}`;
    await recorderWith(stream(() => "undelivered").send).recordDonation(session(id), new Date());
    const ledger = createLedgerCredits({ pool });
    assert.equal((await ledger.listOwed()).some((o) => o.spendId === `donation:${id}`), false, "minutes old: the site is still on it");
    await pool.query(`UPDATE site.ledger_credits SET created_at = now() - interval '2 hours' WHERE spend_id = $1`, [`donation:${id}`]);
    const shown = (await ledger.listOwed()).find((o) => o.spendId === `donation:${id}`);
    assert.ok(shown);
    assert.equal(shown!.state, "retrying");
    assert.equal(shown!.lastOutcome, "undelivered");
    assert.equal(shown!.kind, "donation");
    assert.ok(Date.now() - new Date(shown!.since).getTime() > 60 * 60_000);
  });

  await t.test("gift and sub cards: owed and delivered once; a redelivery after delivery sends nothing", async () => {
    const s = stream();
    const ledger = createLedgerCredits({ pool, send: s.send });
    const spendId = `gift:cs_${next()}`;
    const credit = { spendId, kind: "gift" as const, payload: { kind: "gift", spendId, amount: 1000, currency: "usd" }, amountCents: 1000, currency: "usd", paidAt: new Date() };
    await ledger.oweAndDeliver(credit);
    await ledger.oweAndDeliver(credit);
    assert.equal(s.sent.length, 1);
    assert.ok((await row(spendId))?.delivered_at);
  });

  await t.test("history: a donation recorded before the ledger table existed is not re-sent by its redelivery", async () => {
    const id = `cs_${next()}`;
    await pool.query(
      `INSERT INTO site.donations (stripe_session_id, external_id, amount_cents, currency) VALUES ($1, $1, 500, 'usd')`, [id]);
    const s = stream();
    await recorderWith(s.send).recordDonation(session(id), new Date());
    assert.equal(s.sent.length, 0, "no row = delivered (no backfill, no surprise alert)");
    assert.equal(await row(`donation:${id}`), undefined);
  });

  await t.test("PayPal: a tip whose credit died after the completing UPDATE is delivered by PayPal's redelivery (was: returned early)", async () => {
    const fx = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "paypal", "payment.capture.completed.json"), "utf8"));
    const order = `ord-${next()}`;
    fx.resource.custom_id = order;
    fx.resource.id = `CAP${next()}`;
    await pool.query(
      `INSERT INTO site.donations (provider, external_id, display_name, message, amount_cents, currency, status) VALUES ('paypal', $1, 'P Tipper', 'hi', 5700, 'usd', 'pending')`, [order]);
    const crash = { send: async () => { throw new Error("the process died before stream-api answered"); } };
    const dying = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: guest, ledger: createLedgerCredits({ pool, send: crash.send as never }) });
    await assert.rejects(() => dying.onCaptureCompleted(fx), /process died/);
    const status = (await pool.query(`SELECT status FROM site.donations WHERE external_id = $1`, [order])).rows[0].status;
    assert.equal(status, "completed", "the row was completed before the death");
    const spendId = `donation:paypal:${fx.resource.id}`;
    assert.ok((await row(spendId))?.payload, "and the credit owed with it, in the same transaction");
    const s = stream();
    const h = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: guest, ledger: createLedgerCredits({ pool, send: s.send }) });
    await h.onCaptureCompleted(fx); // PayPal redelivers (no 2xx was sent)
    assert.equal(s.sent.length, 1, "the redelivery delivered the owed credit");
    assert.equal(s.sent[0]!.spendId, spendId);
    assert.equal(s.sent[0]!.amount, 5700);
    assert.equal(s.sent[0]!.netUsd, 49.39, "PayPal's own net, as the first attempt would have sent");
    await h.onCaptureCompleted(fx);
    assert.equal(s.sent.length, 1, "and never again once delivered");
  });
});

// The PayPal tip's transaction must not wait on the shared pool (task 96 review). The completing
// UPDATE and its owed credit share one pooled client; a donor identity lookup made while that client
// is held needs a SECOND connection from the same pool. The site's pool is 10 connections with no
// wait timeout, so ten captures at once each held one and waited for an eleventh, and every page of
// the site waited with them. Here: a pool of ONE connection, and an identity lookup that queries that
// pool itself. It gives up after 3 s (so a red run fails instead of hanging the file); the capture
// must complete well inside its own deadline.
test("PayPal: a capture completes on a one-connection pool whose identity lookup uses the same pool", { skip }, async (t) => {
  assert.ok(!unsafe);
  const pool = new Pool({ connectionString: DB_URL, max: 1 });
  const tag = `pp1${RUN}`;
  const donor = `@${tag}:site.test`;
  const order = `ord-${tag}`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.ledger_credits WHERE spend_id LIKE $1`, [`%${tag}%`]);
    await pool.query(`DELETE FROM site.donations WHERE external_id = $1`, [order]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [donor]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, username_color) VALUES ($1, 'Pool Donor', '#112233')`, [donor]);
  await pool.query(
    `INSERT INTO site.donations (provider, external_id, matrix_id, display_name, message, amount_cents, currency, status)
     VALUES ('paypal', $1, $2, '', 'hi', 5700, 'usd', 'pending')`, [order, donor]);
  const fx = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "paypal", "payment.capture.completed.json"), "utf8"));
  fx.resource.custom_id = order;
  fx.resource.id = `CAP${tag}`;
  let lookups = 0;
  const identity = async (matrixId: string) => {
    lookups++;
    const q = pool.query<{ display_name: string | null; username_color: string | null }>(
      `SELECT display_name, username_color FROM site.users WHERE matrix_id = $1`, [matrixId]);
    const r = await Promise.race([q, new Promise<never>((_, no) => setTimeout(() => no(new Error("identity lookup waited 3 s for a connection")), 3000))]);
    return { username: r.rows[0]?.display_name || "x", usernameColor: r.rows[0]?.username_color ?? null, usernameStyle: null };
  };
  const s = stream();
  const h = createPaypalWebhookHandlers({ pool, credits: noCredits, getChatIdentity: identity, ledger: createLedgerCredits({ pool, send: s.send }) });
  const started = Date.now();
  await Promise.race([h.onCaptureCompleted(fx), new Promise<never>((_, no) => setTimeout(() => no(new Error("the capture did not complete in 5 s")), 5000))]);
  assert.ok(Date.now() - started < 2500, `the capture took ${Date.now() - started} ms`);
  assert.equal(lookups, 1, "a signed-in, non-anonymous donor is looked up");
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.donor, "Pool Donor", "the account's own name: the card wears it");
  assert.equal(s.sent[0]!.usernameColor, "#112233");
  assert.equal((await pool.query(`SELECT status FROM site.donations WHERE external_id = $1`, [order])).rows[0].status, "completed");
});

// Task 113: the rare red (one run in nine of the whole web suite, 1 in 45 of these files together):
// a sweep here claimed a due row the owed-actions suite had made due, or the reverse. Every suite that
// puts rows in site.ledger_credits now holds one lock for its whole run.
test("the ledger suites run one at a time: each holds the shared lock for its whole run", { skip }, async () => {
  for (const f of ["ledgerCredits.db.test.ts", "ledgerCreditsOwedActions.db.test.ts", "ledgerCreditsErase.db.test.ts"]) {
    const src = readFileSync(join(import.meta.dirname, f), "utf8");
    assert.match(src, /before\(async \(\) => \{ if \(lockPool\) releaseLedgerLock = await holdLedgerSweepLock\(lockPool\); \}\);/, `${f} takes the lock`);
    assert.match(src, /after\(async \(\) => \{ await releaseLedgerLock\?\.\(\); await lockPool\?\.end\(\); \}\);/, `${f} lets it go`);
  }
  // Held now, by this file: another suite would wait.
  const other = new Pool({ connectionString: DB_URL, max: 1 });
  try {
    const got = (await other.query(`SELECT pg_try_advisory_lock(hashtextextended('bb-test:site.ledger_credits', 0)) AS ok`)).rows[0].ok;
    assert.equal(got, false, "the lock was free while this suite ran");
  } finally { await other.end(); }
  assert.match(readFileSync(join(import.meta.dirname, "ledgerCredits.db.test.ts"), "utf8").trimEnd(), /\}\);$/, "END anchor");
});
