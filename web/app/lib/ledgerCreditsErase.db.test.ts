// "Delete my account" reaches the credits still owed in site.ledger_credits (task 96, after its review).
//
// An owed credit's payload is the /chat/event body: a tip's donor (name, account, payer, look,
// message), a gift's gifter and its recipients, a sub's subscriber. A person who paid while
// stream-api was away and then deleted their account would have had that body re-sent with their
// name, Matrix id and message — a ledger row under that name, and a public card inside the hour —
// and a REFUSED row would have kept them for good. The erase (accountDeletion.ts eraseSiteData)
// now clears the person from every UNDELIVERED row, keeping the money (kind, spendId, amount,
// currency, netUsd, paidAt), so the credit still lands once, as an anonymous one.
//
// Against a REAL database (SQL_PARSE_DATABASE_URL) with the real erase and the real sweep; stream-api
// is a fake `send` (stream-api's side: chat-event-late-credit.db.test.js, "an erased payer").
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { Pool, type PoolClient } from "pg";

const { createLedgerCredits } = await import("./ledgerCredits.ts");
const { eraseSiteData } = await import("./accountDeletion.ts");
const { createGiftAnnounce } = await import("./giftServer.ts");
const { createPaidInvoiceCredit } = await import("./paidInvoiceCredit.ts");
const { createDonationRecorder } = await import("./donationRecorder.ts");

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The suites that put rows in site.ledger_credits run one at a time (a sweep claims every due row: task 113).
const { holdLedgerSweepLock } = await import("./fixtures/ledgerSweepLock.ts");
const lockPool = skip ? null : new Pool({ connectionString: DB_URL, max: 1 });
let releaseLedgerLock: (() => Promise<void>) | null = null;
before(async () => { if (lockPool) releaseLedgerLock = await holdLedgerSweepLock(lockPool); });
after(async () => { await releaseLedgerLock?.(); await lockPool?.end(); });

const RUN = `lce${process.pid}x${Date.now().toString(36)}`;
const ME = `@${RUN}-me:site.test`, OTHER = `@${RUN}-other:site.test`, THIRD = `@${RUN}-third:site.test`;
type Payload = Record<string, unknown>;

test("the erase clears a person from every credit still owed", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const clean = () => pool.query(`DELETE FROM site.ledger_credits WHERE spend_id LIKE $1`, [`%${RUN}%`]);
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const put = async (spendId: string, kind: string, payload: Payload, state: "owed" | "refused" | "delivered" = "owed") => {
    await pool.query(
      `INSERT INTO site.ledger_credits (spend_id, kind, payload, amount_cents, currency, paid_at, next_attempt_at, refused_at, delivered_at, last_outcome)
       VALUES ($1, $2, $3::jsonb, 500, 'usd', now(), now() + interval '1 day',
               CASE WHEN $4 = 'refused' THEN now() END, CASE WHEN $4 = 'delivered' THEN now() END, $5)`,
      [spendId, kind, state === "delivered" ? null : JSON.stringify({ ...payload, spendId, kind }), state, state === "refused" ? "refused_400" : null]);
  };
  const payloadOf = async (spendId: string) =>
    (await pool.query<{ payload: Payload | null; refused_at: Date | null }>(`SELECT payload, refused_at FROM site.ledger_credits WHERE spend_id = $1`, [spendId])).rows[0];
  const erase = async (who: string) => {
    const c: PoolClient = await pool.connect();
    try { await c.query("BEGIN"); const n = await eraseSiteData(c as never, who); await c.query("COMMIT"); return n; }
    catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  };
  /** Nothing of the person is left anywhere in the body. */
  const noTrace = (p: Payload, words: string[]) => {
    const s = JSON.stringify(p);
    for (const w of [ME, ...words]) assert.ok(!s.includes(w), `"${w}" is still in ${s}`);
  };

  // A tip under their own account, wearing their look, with a message.
  const tipOwn = `donation:cs_${RUN}_own`;
  await put(tipOwn, "donation", { donor: "Casey Erased", donorMatrixId: ME, payerMatrixId: null, tipIdentity: "account", anonymous: false,
    usernameColor: "#ff0000", usernameStyle: { glow: true }, amount: 500, currency: "usd", message: "a message of theirs", paidAt: "x" });
  // A tip under a typed name (the payer apart), on a REFUSED row.
  const tipTyped = `donation:paypal:CAP${RUN}`;
  await put(tipTyped, "donation", { donor: "Typed Name", donorMatrixId: null, payerMatrixId: ME, tipIdentity: "plain", anonymous: false,
    usernameColor: null, usernameStyle: null, amount: 500, currency: "usd", message: "typed words", netUsd: 4.5 }, "refused");
  // A community gift they bought, and one where they are ONE recipient of several; a direct gift to them.
  const giftBy = `gift:cs_${RUN}_by`;
  await put(giftBy, "gift", { gifter: "Casey Erased", gifterColor: "#00ff00", gifterMatrixId: ME, usernameStyle: { glow: true }, anonymous: false,
    giftKind: "community", months: 1, count: 2, amount: 1000, currency: "usd",
    recipients: [{ name: "Other One", matrixId: OTHER }, { name: "Third One", matrixId: THIRD }] });
  const giftTo = `gift:cs_${RUN}_to`;
  await put(giftTo, "gift", { gifter: "Other One", gifterColor: null, gifterMatrixId: OTHER, usernameStyle: null, anonymous: false,
    giftKind: "community", months: 1, count: 3, amount: 1500, currency: "usd",
    recipients: [{ name: "Third One", matrixId: THIRD }, { name: "Casey Erased", matrixId: ME }, { name: "Other One", matrixId: OTHER }] });
  const giftDirect = `gift:cs_${RUN}_direct`;
  await put(giftDirect, "gift", { gifter: "Other One", gifterColor: null, gifterMatrixId: OTHER, usernameStyle: null, anonymous: false,
    giftKind: "direct", months: 1, count: 1, amount: 500, currency: "usd", recipients: [{ name: "Casey Erased", matrixId: ME }] });
  // Their subscription month.
  const sub = `sub:sub_${RUN}`;
  await put(sub, "sub", { subscriber: "Casey Erased", subscriberMatrixId: ME, usernameColor: "#0000ff", usernameStyle: { glow: true },
    tier: "Supporter", months: 3, amount: 500, currency: "usd" });
  // Someone else's tip, and their own DELIVERED one: neither is touched.
  const tipOther = `donation:cs_${RUN}_other`;
  await put(tipOther, "donation", { donor: "Other One", donorMatrixId: OTHER, payerMatrixId: null, tipIdentity: "account", anonymous: false,
    usernameColor: "#123456", usernameStyle: null, amount: 500, currency: "usd", message: "other words" });
  const delivered = `donation:cs_${RUN}_done`;
  await put(delivered, "donation", {}, "delivered");
  const otherBefore = (await payloadOf(tipOther))!.payload;

  const n1 = await erase(ME);

  // The tip under their account: Anonymous, no account, no payer, no look, no message — the money kept.
  const own = (await payloadOf(tipOwn))!.payload!;
  noTrace(own, ["Casey Erased", "a message of theirs", "#ff0000"]);
  assert.equal(own.donor, "Anonymous");
  assert.equal(own.anonymous, true);
  assert.equal(own.donorMatrixId, null);
  assert.equal(own.payerMatrixId, null);
  assert.equal(own.tipIdentity, "plain");
  assert.equal(own.message, null);
  assert.deepEqual([own.kind, own.spendId, own.amount, own.currency, own.paidAt], ["donation", tipOwn, 500, "usd", "x"], "the money is intact");

  // The refused typed-name tip: gone from it too, still refused (so still shown), netUsd kept.
  const typed = (await payloadOf(tipTyped))!;
  noTrace(typed.payload!, ["Typed Name", "typed words"]);
  assert.ok(typed.refused_at, "still a refused row: the Admin Panel still shows it");
  assert.equal(typed.payload!.netUsd, 4.5);
  assert.equal(typed.payload!.amount, 500);
  assert.ok((await createLedgerCredits({ pool }).listOwed()).some((o) => o.spendId === tipTyped && o.state === "refused"), "still listed");

  // Their gift: an anonymous gifter, the recipients (other people) unchanged.
  const by = (await payloadOf(giftBy))!.payload!;
  noTrace(by, ["Casey Erased", "#00ff00"]);
  assert.equal(by.gifter, "Anonymous");
  assert.equal(by.anonymous, true);
  assert.equal(by.gifterMatrixId, null);
  assert.deepEqual(by.recipients, [{ name: "Other One", matrixId: OTHER }, { name: "Third One", matrixId: THIRD }]);
  assert.deepEqual([by.count, by.amount], [2, 1000]);

  // A gift where they are one recipient of several: only their entry changes, in place; the gifter stays.
  const to = (await payloadOf(giftTo))!.payload!;
  noTrace(to, ["Casey Erased"]);
  assert.deepEqual(to.recipients, [{ name: "Third One", matrixId: THIRD }, { name: "Deleted account", matrixId: null }, { name: "Other One", matrixId: OTHER }]);
  assert.equal(to.gifterMatrixId, OTHER);
  assert.equal(to.count, 3);

  // A direct gift to them still names one recipient (a direct gift with none is "nothing to announce" and credits nothing).
  const direct = (await payloadOf(giftDirect))!.payload!;
  noTrace(direct, ["Casey Erased"]);
  assert.deepEqual(direct.recipients, [{ name: "Deleted account", matrixId: null }]);

  // Their subscription month: Anonymous, no account, no look; tier, months and money kept.
  const s = (await payloadOf(sub))!.payload!;
  noTrace(s, ["Casey Erased", "#0000ff"]);
  assert.equal(s.subscriber, "Anonymous");
  assert.equal(s.subscriberMatrixId, null);
  assert.deepEqual([s.tier, s.months, s.amount, s.currency], ["Supporter", 3, 500, "usd"]);

  // Untouched: someone else's credit, and a delivered row.
  assert.deepEqual((await payloadOf(tipOther))!.payload, otherBefore);
  assert.equal((await payloadOf(delivered))!.payload, null);
  assert.ok((n1.ledgerCredits ?? 0) >= 6, `the erase counts what it cleared: ${JSON.stringify(n1)}`);

  // The next send carries nothing of them — and is still sent, once, with its money. (Each row is sent
  // by `settle`, a redelivery's path; the rows are not due for a sweep, so another test file's sweep on
  // the same database cannot take them first.)
  const sent: Payload[] = [];
  const ledger = createLedgerCredits({ pool, send: async (p) => { sent.push(p); return "delivered"; } });
  for (const id of [tipOwn, tipTyped, giftBy, giftTo, giftDirect, sub, tipOther, delivered]) await ledger.settle(id);
  const mine = sent.filter((p) => String(p.spendId).includes(RUN));
  assert.deepEqual(mine.map((p) => p.spendId).sort(), [tipOwn, giftBy, giftTo, giftDirect, sub, tipOther].sort(), "every owed one sent (the refused one is not)");
  for (const p of mine) if (p.spendId !== tipOther) noTrace(p, ["Casey Erased", "a message of theirs"]);
  assert.equal(mine.find((p) => p.spendId === tipOwn)!.amount, 500);

  // Run twice: nothing more to clear, nothing changed.
  const typedBefore = (await payloadOf(tipTyped))!.payload;
  const n2 = await erase(ME);
  assert.equal(n2.ledgerCredits, 0, "a second erase finds nothing of them");
  assert.deepEqual((await payloadOf(tipTyped))!.payload, typedBefore);
});

// The erase's scrub must not be undone by a redelivery (an automated review of the first erase
// commit): Stripe redelivers a gift or a paid month (or the money journal replays it), and the
// payload is BUILT AGAIN from the provider's Matrix ids. The stored row is the single truth of what
// is sent — owe() keeps the first payload, and every send of an existing row sends what is stored.
// And a payment first owed AFTER its payer's deletion is erased as it is owed (site.users.deleted_at).
test("a redelivery sends the STORED payload: an erase is never undone, and a deleted payer is erased as owed", { skip }, async (t) => {
  assert.ok(!unsafe);
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const R = `${RUN}r`;
  const P = (n: string) => `@${R}-${n}:site.test`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.ledger_credits WHERE spend_id LIKE $1`, [`%${R}%`]);
    await pool.query(`DELETE FROM site.donations WHERE stripe_session_id LIKE $1`, [`%${R}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${R}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  const users = async (...rows: [string, string][]) => {
    for (const [id, name] of rows) await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [id, name]);
  };
  const erase = async (who: string) => {
    const c: PoolClient = await pool.connect();
    try { await c.query("BEGIN"); await eraseSiteData(c as never, who); await c.query("COMMIT"); }
    catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  };
  const stored = async (spendId: string) =>
    (await pool.query<{ payload: Payload | null; delivered_at: Date | null }>(`SELECT payload, delivered_at FROM site.ledger_credits WHERE spend_id = $1`, [spendId])).rows[0];
  /** A fake stream-api answering `answer`; what it was sent. */
  const api = (answer: string) => { const sent: Payload[] = []; return { sent, ledger: createLedgerCredits({ pool, send: async (p) => { sent.push(p); return answer; } }) }; };
  const none = (p: Payload | null | undefined, id: string, name: string) => {
    const s = JSON.stringify(p ?? {});
    assert.ok(!s.includes(id) && !s.includes(name), `${id} / ${name} is in ${s}`);
  };
  const gift = (sessionId: string, gifter: string, recipients: string[]) => ({
    gifter, anonymous: false, giftKind: "community" as const, months: 1, recipients, slots: recipients.length,
    amountCents: 1000, currency: "usd", sessionId, paidAt: new Date(),
  });
  const card = (spendId: string, matrixId: string) => ({ matrixId, spendId, months: 2, amount: 500, currency: "usd", priceId: null });
  const look = (name: string) => async () => ({ username: name, usernameColor: "#abcdef", usernameStyle: null });

  await t.test("gift: owed → erase → announced again for the same session → sent and stored carry no trace of them", async () => {
    const me = P("g1"), other = P("g2");
    await users([me, "Gift Giver"], [other, "Gift Getter"]);
    const sessionId = `cs_${R}_gift`;
    await createGiftAnnounce({ pool, ledger: api("undelivered").ledger })(gift(sessionId, me, [other])); // stream-api away
    await erase(me);
    const again = api("undelivered");
    await createGiftAnnounce({ pool, ledger: again.ledger })(gift(sessionId, me, [other])); // Stripe redelivers
    assert.equal(again.sent.length, 1);
    none(again.sent[0], me, "Gift Giver");
    assert.equal(again.sent[0]!.gifter, "Anonymous");
    none((await stored(`gift:${sessionId}`))!.payload, me, "Gift Giver");
    assert.deepEqual((await stored(`gift:${sessionId}`))!.payload!.recipients, [{ name: "Gift Getter", matrixId: other }], "the other person's entry is theirs");
  });

  await t.test("paid month: owed → erase → the same invoice credited again → sent and stored carry no trace of them", async () => {
    const me = P("s1");
    await users([me, "Sub Scriber"]);
    const spendId = `sub:sub_${R}`;
    await createPaidInvoiceCredit({ ledger: api("undelivered").ledger, getChatIdentity: look("Sub Scriber") })(card(spendId, me), "Supporter", new Date());
    await erase(me);
    const again = api("delivered");
    // The rebuild still reads the provider's Matrix id and a look for it.
    await createPaidInvoiceCredit({ ledger: again.ledger, getChatIdentity: look("Sub Scriber") })(card(spendId, me), "Supporter", new Date());
    assert.equal(again.sent.length, 1);
    none(again.sent[0], me, "Sub Scriber");
    assert.deepEqual([again.sent[0]!.subscriber, again.sent[0]!.amount, again.sent[0]!.months], ["Anonymous", 500, 2], "credited, as nobody");
    assert.ok((await stored(spendId))!.delivered_at);
  });

  await t.test("unchanged (no erase): a redelivery sends the first stored payload, and the credit lands once", async () => {
    const me = P("u1"), other = P("u2");
    await users([me, "First Name"], [other, "Recipient"]);
    const sessionId = `cs_${R}_same`;
    await createGiftAnnounce({ pool, ledger: api("undelivered").ledger })(gift(sessionId, me, [other]));
    const first = (await stored(`gift:${sessionId}`))!.payload;
    await pool.query(`UPDATE site.users SET display_name = 'Renamed Since' WHERE matrix_id = $1`, [me]);
    const again = api("delivered");
    await createGiftAnnounce({ pool, ledger: again.ledger })(gift(sessionId, me, [other]));
    assert.equal(again.sent.length, 1);
    const sent = { ...again.sent[0]! };
    delete sent.paidAt; // added at send time
    assert.deepEqual(sent, first, "the stored payload, not the rebuild");
    assert.equal(again.sent[0]!.gifter, "First Name");
    const third = api("delivered");
    await createGiftAnnounce({ pool, ledger: third.ledger })(gift(sessionId, me, [other]));
    assert.equal(third.sent.length, 0, "delivered once, never again");
  });

  await t.test("a payment first owed AFTER its payer's deletion is erased as it is owed (gift, paid month, tip)", async () => {
    const gone = P("d1"), other = P("d2");
    await users([gone, "Long Gone"], [other, "Still Here"]);
    await erase(gone); // the tombstone: display_name 'Deleted account', deleted_at set
    const a = api("delivered");
    await createGiftAnnounce({ pool, ledger: a.ledger })(gift(`cs_${R}_late1`, gone, [other]));
    await createGiftAnnounce({ pool, ledger: a.ledger })(gift(`cs_${R}_late2`, other, [gone]));
    await createPaidInvoiceCredit({ ledger: a.ledger, getChatIdentity: look("Deleted account") })(card(`sub:sub_${R}_late`, gone), "Supporter", new Date());
    const tipSession = {
      id: `cs_${R}_late3`, object: "checkout.session", mode: "payment", payment_status: "paid", status: "complete",
      amount_total: 500, currency: "usd", payment_intent: `pi_${R}`, metadata: { kind: "donation", matrix_id: gone, message: "late words" },
    } as unknown as import("stripe").default.Checkout.Session;
    await createDonationRecorder({ pool, credits: { recordTipCredit: async () => {} } as never, getChatIdentity: look("Deleted account"), ledger: a.ledger })
      .recordDonation(tipSession, new Date());
    assert.equal(a.sent.length, 4, "each still sent, once");
    for (const p of a.sent) none(p, gone, "Long Gone");
    assert.equal(a.sent[0]!.gifter, "Anonymous");
    assert.deepEqual(a.sent[1]!.recipients, [{ name: "Deleted account", matrixId: null }]);
    assert.equal(a.sent[2]!.subscriber, "Anonymous");
    assert.deepEqual([a.sent[3]!.donor, a.sent[3]!.message, a.sent[3]!.amount], ["Anonymous", null, 500]);
  });
});
