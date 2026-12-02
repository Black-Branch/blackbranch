// Patreon: credit a pledge only when Patreon says its charge is PAID (security read S9a).
//
// What Patreon sends (docs.patreon.com, "Webhooks" and the Member resource): `members:pledge:create`
// when a new pledge is made, `members:update` on membership changes INCLUDING "payment charging
// events", `members:pledge:update` on an upgrade/downgrade, `members:pledge:delete` when the patron
// cancels. The member's `last_charge_status` is the result of the last attempted charge — 'Paid' is
// the only successful one (others: Pending, Declined, Refunded, Fraud, Deleted, Other) — with
// `last_charge_date` its date and `pledge_relationship_start` the start of the pledge chain (an
// upgrade does not change it). A create can carry a charge that is still Pending, a free trial (no
// charge at all), or a decline; until 2026-11 every create was credited in full regardless.
//
// The rule:
//   • A pledge chain is RECORDED (stream.patreon_pledges) when Patreon says it began:
//     members:pledge:create or members:create. That record is what makes a later 'Paid' a new
//     pledge — a 'Paid' for a chain never seen beginning is a renewal (or a pledge from before this
//     rule), and is not credited, exactly as renewals never were.
//   • The FIRST delivery for a recorded chain that says 'Paid' credits it once — the alert, the bar,
//     the timer and support_events through alert.dispatch, at that moment, for what the charge PAID
//     (currently_entitled_amount_cents). The charge, its amount and its ledger key
//     (`pledge:<member>:<start>:<charge>`) are claimed on the pledge's record first, once; a
//     redelivery credits that same claim (the ledger's unique event_id makes it once), a later
//     charge is a renewal. A pledge credited before this rule keeps its old key (the delivery's signature).
//   • 'Refunded', 'Fraud' or 'Deleted' for the CREDITED charge (same last_charge_date) reverses it
//     through the one reversal implementation (money.js reverseSupport): the take-home comes off
//     lifetime support, tiers and sponsor weight; the bar and timer are untouched, and an alert
//     already shown stays shown — as for every other provider. A refund that arrives before the
//     credit is held and taken back when the credit lands. A refund of a LATER charge (a renewal
//     we never credited) reverses nothing.
//   • A charge is this pledge's only if it falls on or after the pledge's start: Patreon keeps one
//     member record across a patron's pledges, so a returning patron's create carries the LAST
//     pledge's charge (Paid or refunded), which must neither credit nor reverse the new one.
//   • A refund of this pledge's charge that arrives before the pledge is recorded is held all the same.
//   • 'Declined' and 'Pending' credit nothing. A decline after the credited charge is a renewal
//     that failed; the first payment stands. A cancellation (pledge:delete) ends future billing;
//     what was paid stays paid.
// Every delivery writes one journal line with the member's tag (journalMember — never the member id,
// never a name), the trigger and the charge status, so the owner can read which case their Patreon is.

'use strict';

const crypto = require('crypto');

// ── How the journal names a Patreon member ──────────────────────────────────────────────────────
// `m:<8 hex>`, never the member id (config/patreon-ids.mjs, generated here and into web): the key is
// from STREAM_API_SECRET; with none, a random key of this process (never one anyone can compute).
const { PATREON_IDS } = require('./patreonIds.generated');
let ownLogKey = null;
function logKey(env = process.env) {
  if (env !== process.env) return env.STREAM_API_SECRET ? PATREON_IDS.key(crypto, env.STREAM_API_SECRET) : crypto.randomBytes(32);
  if (!ownLogKey) {
    if (!env.STREAM_API_SECRET) console.warn('[patreon] STREAM_API_SECRET unset — log lines tag Patreon ids with a key of this process only');
    ownLogKey = env.STREAM_API_SECRET ? PATREON_IDS.key(crypto, env.STREAM_API_SECRET) : crypto.randomBytes(32);
  }
  return ownLogKey;
}
/** A member, as a log line names it. `env` other than the process's own: a test computing what a
 *  child process writes. */
const journalMember = (memberId, env = process.env) => PATREON_IDS.memberTag(crypto, logKey(env), memberId);

const REVERSING = new Map([['refunded', 'refund'], ['fraud', 'dispute'], ['deleted', 'refund']]);
const STARTS_A_PLEDGE = new Set(['members:pledge:create', 'members:create']);
const HANDLED = new Set([...STARTS_A_PLEDGE, 'members:update', 'members:pledge:update', 'members:pledge:delete', 'members:delete']);

/** A Patreon ISO datetime as a Date, or null. */
function when(v) {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** An instant at whole seconds: Patreon sends some times with milliseconds and some without. */
const toSecond = (d) => new Date(Math.floor(d.getTime() / 1000) * 1000);

/** How far BEFORE the pledge's start its first charge may be stamped and still be its own. Patreon's
 *  order of the two stamps is not documented; an upfront charge is made in the same minute as the
 *  pledge. A returning patron's earlier charge is a billing cycle or more older, and the database's
 *  one-credit-per-charge rule refuses a charge credited to an earlier pledge whatever the window. */
const STAMP_TOLERANCE_MS = 5 * 60 * 1000;

/** A refund for a pledge with no record is held only for its FIRST charge — the one whose create may
 *  still be on its way (Patreon retries a failed delivery for a week). Upfront charging makes the first
 *  charge at the start; a declined first charge is retried over days; renewals are a month on. */
const FIRST_CHARGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** One charge of one pledge chain, as a ledger key (before alert.js prefixes `alert:patreon:`).
 *  The charge is in the key so a refund held for one charge never nets a different one; the chain
 *  credits once because only one charge can claim it (handle()). */
function chargeKey(memberId, start, charged) {
  return `pledge:${memberId}:${start.toISOString()}:${toSecond(charged).toISOString()}`;
}

/**
 * `credit(body, { eventId, cents })` celebrates and credits one pledge (webhooks.js → alert.dispatch);
 * `reverse({ originalEventId, ref, reason, kind })` is money.js reverseSupport; `ledgerEventId` is
 * alert.js's. Each handle() resolves once the ledger has answered, or throws (the webhook answers
 * 500 and Patreon redelivers). `sig` is the delivery's signature: before this rule a pledge's ledger
 * key was `alert:patreon:<signature>`, so a redelivered create of a pledge credited then is found by it.
 */
function createPatreonPledges({ pool, credit, reverse, ledgerEventId, notifyOwner = () => {} }) {
  async function handle(event, body, { sig = '' } = {}) {
    const memberId = typeof body?.data?.id === 'string' ? body.data.id.trim() : '';
    const a = body?.data?.attributes || {};
    const status = typeof a.last_charge_status === 'string' ? a.last_charge_status : null;
    const charged = when(a.last_charge_date);
    const start = when(a.pledge_relationship_start);
    const line = (outcome) => `[patreon] ${event} member=${journalMember(memberId)} charge=${status ?? 'none'} patron=${a.patron_status ?? 'none'} → ${outcome}`;
    const say = (outcome) => console.log(line(outcome));
    // A case a person must look at gets its own marker, so it can be grepped from the journal.
    const flag = (marker, outcome) => console.warn(`[${marker}] ${line(outcome)}`);
    if (!HANDLED.has(event)) return say('ignored (not a membership trigger)');
    if (!memberId || !start) return say('no credit — the payload names no member or pledge start');

    if (STARTS_A_PLEDGE.has(event)) {
      await pool.query(
        `INSERT INTO stream.patreon_pledges (member_id, pledge_start, first_event, first_charge_status)
         VALUES ($1, $2, $3, $4) ON CONFLICT (member_id, pledge_start) DO NOTHING`,
        [memberId, start, event, status]);
    }
    const row = (await pool.query(
      `SELECT credited_charge_date, credited_cents, credited_event_id FROM stream.patreon_pledges WHERE member_id = $1 AND pledge_start = $2`,
      [memberId, start])).rows[0];
    const lower = (status || '').toLowerCase();
    const reason = REVERSING.get(lower);
    // The member's last charge is the member's, not this pledge's: a patron who left and pledged
    // again keeps the same member record, so a new pledge can arrive carrying an EARLIER pledge's
    // charge. It is this pledge's only if it falls on or after the pledge's start (less
    // STAMP_TOLERANCE_MS) — compared as instants (any offset) at whole seconds, since Patreon sends
    // some times without milliseconds.
    const ours = charged != null && toSecond(charged).getTime() >= toSecond(start).getTime() - STAMP_TOLERANCE_MS;
    const key = charged ? chargeKey(memberId, start, charged) : null;
    const credited = row?.credited_charge_date ? toSecond(new Date(row.credited_charge_date)).getTime() : null;

    if (!row && reason && lower !== 'deleted' && ours) {
      // A refund (or fraud refund) of this pledge's FIRST charge that arrives before the pledge is
      // recorded (its create answered 500 and Patreon retries it): HELD on that charge, so the
      // create's retry nets it.
      if (charged.getTime() - start.getTime() <= FIRST_CHARGE_WINDOW_MS) {
        const out = await reverse({ originalEventId: ledgerEventId('patreon', key), ref: `patreon:${lower}`, reason, kind: 'pledge' });
        if (out.status >= 400) throw new Error(`reversal refused (${out.status})`);
        return flag('patreon-refund-before-create', `${reason} held for this pledge's first charge — its create has not arrived yet; if this pledge was credited before the paid-charge rule it is NOT reversed: check by hand`);
      }
      // A later charge of a pledge the site has no record of: one older than the records keep
      // (PLEDGE_RECORD_DAYS — its renewals were never credited) or one from before the paid-charge rule
      // (its credit, if any, was keyed by a delivery signature this update does not carry). Not
      // reversed blind: the owner is told (a phone alert, no names) and checks by hand. (A refund of a
      // pledge's FIRST charge is matched above by its ledger key, record or not.)
      notifyOwner('patreon.refund-no-record', 'A Patreon refund needs a look',
        `Patreon reported a ${reason} for a pledge the site keeps no record of (older than ${PLEDGE_RECORD_DAYS} days, or from before the paid-charge rule). Nothing was taken off; check it in Patreon.`);
      return flag('patreon-refund-no-record', `${reason} for a pledge the site keeps no record of (older than ${PLEDGE_RECORD_DAYS} days, or from before the paid-charge rule) — not reversed — check by hand`);
    }
    if (!row) return say('no credit — this pledge was not seen beginning (a renewal, or a pledge from before)');

    if (lower === 'paid') {
      if (!charged) return say('no credit — Paid with no charge date');
      if (!ours) return say('no credit — the last charge is from an earlier pledge');
      if (credited != null && credited !== toSecond(charged).getTime()) return say('already credited (a renewal)');
      // What the charge PAID: Patreon's currently_entitled_amount_cents, "the amount in cents that the
      // member is entitled to … a current pledge, or payment that covers the current payment period"
      // (docs.patreon.com, Member). Never will_pay_amount_cents ("the amount the user will pay at the
      // next pay cycle" — intent). A claimed charge credits the amount claimed with it, whatever a
      // later delivery says.
      let cents = row.credited_cents != null ? Number(row.credited_cents) : Number(a.currently_entitled_amount_cents || 0);
      let eventId = row.credited_event_id ?? key;
      // A Paid with no amount credits nothing and does not use up the pledge's one credit.
      if (!(cents > 0)) return say('no credit — Paid with no amount paid');
      if (credited == null) {
        // Credited before this rule (its ledger key was the delivery's own signature): a redelivery
        // of that very create claims the pledge under THAT key, so it and every later delivery for
        // the charge reach the ledger row that exists and credit nothing.
        const legacy = sig ? (await pool.query(`SELECT 1 FROM stream.support_events WHERE event_id = $1`, [ledgerEventId('patreon', sig)])).rows.length > 0 : false;
        // Claim the pledge's one credit for THIS charge and amount before crediting it. The database
        // refuses a charge another pledge of the member already claimed
        // (patreon_pledges_one_credit_per_charge); a claim that loses a race to another charge leaves
        // this one a renewal. A process that dies after the claim credits on Patreon's redelivery:
        // the claimed charge is credited again, and the ledger's unique key makes that once.
        let claimed;
        try {
          claimed = await pool.query(
            `UPDATE stream.patreon_pledges SET credited_at = NOW(), credited_charge_date = $3, credited_cents = $4, credited_event_id = $5
              WHERE member_id = $1 AND pledge_start = $2 AND credited_at IS NULL RETURNING credited_cents, credited_event_id`,
            [memberId, start, toSecond(charged), cents, legacy ? sig : key]);
        } catch (e) {
          if (e && e.code === '23505') return say('no credit — this charge already counted for another pledge of this member');
          throw e;
        }
        if (!claimed.rowCount) return say('already credited (another charge claimed this pledge)');
        cents = Number(claimed.rows[0].credited_cents);
        eventId = claimed.rows[0].credited_event_id;
      }
      // A later delivery for the credited charge reaches a ledger row that exists: say so, and send
      // nothing (the ledger would refuse it anyway) — a journal that reads "credited" here would count
      // decisions as money.
      const already = (await pool.query(`SELECT 1 FROM stream.support_events WHERE event_id = $1`, [ledgerEventId('patreon', eventId)])).rows.length > 0;
      if (already) return say('already credited — nothing added');
      await credit(body, { eventId, cents });
      return say(`credited ${cents}c`);
    }

    if (reason) {
      if (!charged) return say('nothing reversed — no charge date');
      if (!ours) return say('nothing reversed — the charge is from an earlier pledge');
      // A refund is matched to the credited charge by its date (Patreon's last_charge_date of the
      // refunded charge). A Deleted charge that was never credited is a pending charge Patreon dropped.
      if (credited == null && lower === 'deleted') return say('nothing reversed — a pending charge Patreon dropped');
      if (credited != null && credited !== toSecond(charged).getTime()) {
        // A refund of a later charge (a renewal, never credited) — or a real refund Patreon re-dated:
        // a person must be able to tell, so it is flagged, never a quiet line.
        return flag('patreon-refund-not-matched', 'nothing reversed — not the credited charge (a renewal\'s refund, or a re-dated refund: check by hand)');
      }
      const out = await reverse({ originalEventId: ledgerEventId('patreon', row.credited_event_id ?? key), ref: `patreon:${lower}`, reason, kind: 'pledge' });
      if (out.status >= 400) throw new Error(`reversal refused (${out.status})`);
      if (credited != null) {
        await pool.query(`UPDATE stream.patreon_pledges SET reversed_at = COALESCE(reversed_at, NOW()) WHERE member_id = $1 AND pledge_start = $2`, [memberId, start]);
      }
      return say(out.status === 202 ? `${reason} held until the credit lands` : `${reason} reversed`);
    }
    return say('no credit — the charge has not been paid');
  }
  return { handle };
}

/** How long a pledge record and a held Patreon refund are kept: past it they can no longer matter.
 *  Patreon retries a failed webhook delivery for days, not months (FIRST_CHARGE_WINDOW_MS above: a
 *  week), and a refund or a card dispute of a charge comes within the card networks' 120-day dispute
 *  limit; 180 days covers both with room. A refund arriving later finds no pledge record: it is
 *  flagged (`[patreon-refund-no-record]`) and the owner gets a phone alert, never applied blind (a refund of
 *  the pledge's credited first charge is still matched by the ledger key and reversed). The LEDGER line keeps its
 *  key, member id included, for good: that key is what stops an old signed delivery, replayed, from
 *  being counted twice (handle() checks it before every credit) — shortening it would open that.
 *  @test-only exported so patreon-link.db.test.js ages its rows past it; the prune below reads it here. */
const PLEDGE_RECORD_DAYS = 180;
/** The daily prune (webhooks.js runs it): pledge records and held Patreon refunds past their keeping
 *  time. Returns how many rows went. */
async function prunePledgeRecords(pool) {
  const a = await pool.query(
    `DELETE FROM stream.patreon_pledges WHERE COALESCE(credited_at, seen_at) < NOW() - make_interval(days => $1)`, [PLEDGE_RECORD_DAYS]);
  const b = await pool.query(
    `DELETE FROM stream.support_reversal_holds WHERE event_id LIKE 'alert:patreon:%' AND updated_at < NOW() - make_interval(days => $1)`, [PLEDGE_RECORD_DAYS]);
  return a.rowCount + b.rowCount;
}

module.exports = { createPatreonPledges, journalMember, prunePledgeRecords, PLEDGE_RECORD_DAYS };
