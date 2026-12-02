// Payment-platform receivers for the unified alert system: Ko-fi + Patreon
// webhooks (public HTTP, authenticated by each platform's own token/signature —
// NOT requireInternal, since they arrive from the platform via the CF tunnel) and
// the Streamlabs Socket API (outbound socket.io). All normalize → alert.dispatch,
// which computes take-home via economics.js and fans out the full alert.
//
// ── Acknowledgement and redelivery (who brings a lost event back) ──────────────
// alert.dispatch HOLDS the celebration until the ledger answers, retries a transient ledger
// failure a bounded number of times, and REJECTS (LedgerWriteError, nothing fired, the event kept
// for reconciliation) when the write cannot land (alert.js). What a provider adds on top is
// redelivery across a crash or restart, and that only works if nothing here tells it
// "done" before the ledger has answered:
//   • Ko-fi — expects a 200; without one it "will retry a reasonable number of times with the
//     same message_id" (help.ko-fi.com, "Does Ko-fi have an API or webhook?"; no schedule is
//     published). So the 200 is sent only AFTER dispatch resolves; a throw answers 500.
//   • Patreon — stores undelivered events and retries at roughly 30 s, 5 min, 15 min, 1 h, 3 h,
//     1 day and 1 week, then needs a manual retry; repeated failures mark the webhook `paused`
//     (docs.patreon.com, "Robust Retries" and the webhook's `paused` attribute). Same rule: the
//     200 follows the ledger's answer; a throw answers 500.
//   • Streamlabs — a socket, no acknowledgement at all; it re-emits recent history on
//     every reconnect, which is the only redelivery there is.
// The in-memory replay guard (createReplayGuard) remembers an id only once its dispatch
// has resolved. While one delivery is in flight a second waits for it (never runs it
// twice, never answers "done" early); a delivery that throws is forgotten, so the
// provider's retry runs again. The guard dies with the process — the ledger's unique
// event_id is the durable answer across a restart.

'use strict';
const crypto = require('crypto');
const { instanceConfig } = require('./instance-config');
const { io } = require('socket.io-client');
const economics = require('./economics');
const { createPatreonPledges, journalMember, prunePledgeRecords } = require('./patreon-pledges');
const { DELETION_IN_FLIGHT_SQL } = require('./account-erase');
const { withMembershipLock, MembershipBusy } = require('./membership-lock');
const { notify } = require('./notify');
const { DELETION_IN_PROGRESS } = require('./deletionInProgress.generated');
const { ledgerEventId } = require('./alert');

// Constant-time string comparison. Hashing both sides to a fixed-width digest
// first means the buffers are always equal length (timingSafeEqual throws
// otherwise) and the comparison leaks neither the secret's length nor where the
// first mismatching byte is.
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Replay guard: remembers each webhook's unique event id for a TTL so a captured,
// valid payload can't be re-POSTed to re-fire a donation alert — which would move
// the support bar and write a phantom support_event. In-process and bounded, like
// stream-api's other in-memory guards; forgetting on restart is fine for replay
// (ids stay unique and platforms don't re-deliver old events after a 200 ack).
function createSeenStore({ ttlMs = 24 * 60 * 60 * 1000, max = 5000 } = {}) {
  const store = new Map(); // id -> expiry epoch ms
  return {
    // True if this id was already processed within the TTL; else records it and
    // returns false. A falsy id is never deduped (fail-open on a missing id).
    isDuplicate(id) {
      if (!id) return false;
      const now = Date.now();
      if (store.size > max) {
        for (const [k, exp] of store) if (exp <= now) store.delete(k);
        // Expiry alone can't shrink a burst of >max ids inside one TTL — evict
        // oldest-first (Map iteration = insertion order) so `max` is a real
        // bound, not a hope. Slightly weakens dedup for the evicted ids, which
        // is the right trade against unbounded growth.
        if (store.size > max) {
          for (const k of store.keys()) {
            if (store.size <= max) break;
            store.delete(k);
          }
        }
      }
      const exp = store.get(id);
      if (exp && exp > now) return true;
      store.set(id, now + ttlMs);
      return false;
    },
    /** Was this id seen within the TTL? Records nothing. */
    has(id) {
      if (!id) return false;
      const exp = store.get(id);
      return !!(exp && exp > Date.now());
    },
  };
}

// One delivery per id at a time, remembered only once it SUCCEEDED. `run(key, fn)`:
//   • key seen before (its fn resolved) → { replay: true }, fn not run;
//   • the same key in flight → waits for that delivery, then { replay: true } — or its
//     rejection, so the caller answers an error and the provider retries;
//   • otherwise runs fn; on success the key is remembered, on a throw it is NOT.
// The bookkeeping before fn is synchronous, so two deliveries in the same tick still see
// each other. A falsy key is never deduped (fail-open, like the seen store).
function createReplayGuard(opts) {
  const seen = createSeenStore(opts);
  const inflight = new Map();
  return {
    run(key, fn) {
      const start = () => { try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e); } };
      if (!key) return start().then((result) => ({ replay: false, result }));
      if (seen.has(key)) return Promise.resolve({ replay: true });
      const running = inflight.get(key);
      if (running) return running.then(() => ({ replay: true }));
      const p = start();
      inflight.set(key, p);
      return p.then(
        (result) => { inflight.delete(key); seen.isDuplicate(key); return { replay: false, result }; },
        (e) => { inflight.delete(key); throw e; },
      );
    },
  };
}

// Patreon's member triggers: each one may change what a linked patron's membership gives on the site.
const PATREON_MEMBER_TRIGGERS = new Set(['members:create', 'members:update', 'members:delete', 'members:pledge:create', 'members:pledge:update', 'members:pledge:delete']);
const PATREON_MEMBER_ID = /^[A-Za-z0-9-]{1,64}$/;

/** The paying Patreon user's id in a member body (numeric), or null. */
function patreonUserId(body) {
  const id = body?.data?.relationships?.user?.data?.id;
  return typeof id === 'string' && /^[0-9]{1,20}$/.test(id) ? id : null;
}

/** "Link Patreon"'s inbox (task 71): a member trigger leaves the member's id — and its user's — in
 *  site.subscription_events for web, which reads that member from Patreon with the creator's token
 *  and writes what Patreon says (web/app/lib/subscriptions/patreon.ts). ONLY for a Patreon user a site
 *  account links right now — an unlink under way included (a marked link is still a link until it is
 *  gone: a refund on it must still end the perks, and web's observe never GRANTS on it) — and whose
 *  account is not being deleted: a patron nobody has linked is never written down here — nothing is lost, a person who links later has their membership
 *  read from Patreon at link time. Ids only: the body's name, email and the rest are never kept. Keyed
 *  by the delivery (trigger + raw body), so a redelivery adds nothing. Throws on a database error
 *  (the webhook then answers 500). Called under the Patreon user's lock (processPatreon). */
async function patreonInbox({ pool, event, body, deliveryKey }) {
  if (!PATREON_MEMBER_TRIGGERS.has(event)) return;
  const memberId = typeof body?.data?.id === 'string' ? body.data.id.trim() : '';
  if (!PATREON_MEMBER_ID.test(memberId)) return;
  const user = patreonUserId(body);
  if (!user || !(await pool.query(LINKED_NOW_SQL, ['patreon', user])).rowCount) return;
  const eventId = deliveryKey;
  await pool.query(
    `INSERT INTO site.subscription_events (provider, event_id, event_type, external_id, body)
     VALUES ('patreon', $1, $2, $3, $4) ON CONFLICT (provider, event_id) DO NOTHING`,
    [eventId, event, memberId, JSON.stringify({ member: memberId, user })]);
}

/** A Patreon delivery's own key (trigger + raw body): the inbox's dedup key, so a redelivery adds
 *  nothing. Taken from the signed bytes as they came, before anything of them is kept or parsed. */
function patreonDeliveryKey(event, raw) {
  return 'patreon:' + crypto.createHash('sha256').update(event).update(' ').update(raw).digest('hex');
}

/** SQL, $1 provider and $2 user id: a site account links this account right now (an unlink under way
 *  still counts — the link row exists until the unlink's last step) and the account is not being
 *  deleted (config/deletion-in-progress.mjs). */
const LINKED_NOW_SQL = `SELECT 1 FROM site.subscription_accounts sa
  WHERE sa.provider = $1 AND sa.provider_user_id = $2
    AND NOT ${DELETION_IN_PROGRESS.predicate('sa.matrix_id')}`;

// Ko-fi `type`s that are a purchase, not support (see dispatchKofi).
const KOFI_PURCHASE_TYPES = {
  'Shop Order': { eventType: 'shop-order', label: 'bought from the ko-fi shop' },
  Commission: { eventType: 'commission', label: 'commissioned on ko-fi' },
};

// The money hold (money-hold.js) when this service has none: nothing is ever held.
const NO_HOLD = { keep: () => null, register: () => {} };

/** A kept event could not be written while the door is closed: the sender is answered 503 and sends
 *  it again (never "ok" for money a rollback could erase). Ids only in the line. */
function heldWriteFailed(res, what, e) {
  console.error(`[money-hold] ${what} could NOT be kept (${(e && e.code) || 'error'}) while the front door is closed — answered 503 so it is sent again`);
  res.set('Retry-After', '120');
  return res.status(503).json({ error: 'updating — try again later' });
}

/** A Ko-fi payload as it is kept (task 79): ONLY the fields dispatchKofi and the route read — never the
 *  verification token (the install's secret, already checked), never the payer's e-mail, the shop
 *  items or the shipping address Ko-fi also sends (money-hold-ingress.test.js pins this list against
 *  what the code reads). */
const KOFI_KEPT = ['kofi_transaction_id', 'message_id', 'type', 'is_public', 'from_name', 'message', 'amount', 'currency',
  'is_subscription_payment', 'is_first_subscription_payment', 'tier_name'];
function kofiFields(data) {
  const out = {};
  for (const k of KOFI_KEPT) if (data[k] !== undefined) out[k] = data[k];
  return out;
}

/** A Patreon member body as it is kept (task 79): ONLY what the inbox, the pledge record and the credit
 *  read — the member's id, the pledge's charge fields, the paying user's id, the user's chosen public
 *  name (vanity) and the tier's title. Never the member's full name, e-mail, note or address (pinned
 *  against the code's reads in money-hold-ingress.test.js). */
const PATREON_KEPT_ATTRIBUTES = ['last_charge_status', 'last_charge_date', 'pledge_relationship_start', 'currently_entitled_amount_cents',
  'will_pay_amount_cents', 'pledge_amount_cents', 'patron_status', 'currency', 'pledge_currency'];
function patreonFields(body) {
  const d = body && typeof body.data === 'object' && body.data ? body.data : {};
  const attrs = {};
  for (const k of PATREON_KEPT_ATTRIBUTES) if (d.attributes && d.attributes[k] !== undefined) attrs[k] = d.attributes[k];
  const user = d.relationships && d.relationships.user && d.relationships.user.data;
  const included = (Array.isArray(body && body.included) ? body.included : []).flatMap((i) => {
    if (!i || typeof i !== 'object') return [];
    // (The included object's own type and id, copied: never a literal { type: … } here, which the socket
    // frame scan would read as a frame.)
    const keep = i.type === 'user' ? 'vanity' : i.type === 'tier' || i.type === 'reward' ? 'title' : null;
    if (!keep) return [];
    return [{ ...{ type: i.type, id: i.id }, attributes: { [keep]: i.attributes ? i.attributes[keep] : undefined } }];
  });
  return {
    data: { id: d.id, type: d.type, attributes: attrs, ...(user ? { relationships: { user: { data: { id: user.id, type: user.type } } } } : {}) },
    included,
  };
}

// `pool` and `reverse` (money.js reverseSupport) serve Patreon: a pledge is credited only once
// Patreon says its charge is paid, and a refund of it is reversed (patreon-pledges.js).
// `hold` (money-hold.js): while an update has the front door closed, a verified delivery is KEPT
// (journaled, flushed) and answered ok, and applied through the same path once the door opens.
function registerPaymentWebhooks({ app, wrap, alert, pool, reverse, hold = NO_HOLD }) {
  const replay = createReplayGuard();
  const pledges = createPatreonPledges({ pool, reverse, ledgerEventId, credit: (body, c) => dispatchPatreon(body, c), notifyOwner: notify });
  // Pledge records are kept only while Patreon can still redeliver or refund them (patreon-pledges.js).
  const prune = () => prunePledgeRecords(pool).then((n) => { if (n) console.log(`[patreon] ${n} pledge record(s) past their keeping time removed`); })
    .catch((e) => console.warn(`[patreon] pledge record prune failed: ${e.message}`));
  setTimeout(prune, 10 * 60 * 1000).unref?.();
  setInterval(prune, 24 * 60 * 60 * 1000).unref?.();

  // ── Ko-fi ───────────────────────────────────────────────────────────────
  // Body is application/x-www-form-urlencoded with a single `data` field holding
  // the JSON. Auth = the verification_token inside that JSON.
  app.post('/webhook/kofi', wrap(async (req, res) => {
    let data;
    try { data = JSON.parse(req.body?.data || '{}'); } catch { return res.status(400).json({ error: 'bad data' }); }
    const expected = instanceConfig.get('kofi.verificationToken') || '';
    if (!expected || !safeEqual(String(data.verification_token || ''), expected)) {
      console.warn('[kofi] bad verification token');
      return res.status(401).json({ error: 'unauthorized' });
    }
    // Replay guard on Ko-fi's per-transaction id (present on every real payload).
    const txId = data.kofi_transaction_id || data.message_id || '';
    // While an update has the front door closed: kept (without the verification token — a secret),
    // answered ok only once it is on disk, applied by kofiKept once the door opens.
    let kept;
    try { kept = hold.keep('kofi', txId ? `kofi:${txId}` : '', () => ({ data: kofiFields(data) })); }
    catch (e) { return heldWriteFailed(res, `kofi tx=${txId || '?'}`, e); }
    if (kept) return res.json({ ok: true });
    try {
      const out = await replay.run(txId ? `kofi:${txId}` : '', () => dispatchKofi(data, txId));
      if (out.replay) console.warn(`[kofi] duplicate transaction ${txId} ignored`);
      // ONLY now: the ledger has answered (dispatch held until it did).
      res.json({ ok: true });
    } catch (e) {
      // Not acknowledged: Ko-fi retries a non-200 with the same message_id. Named by
      // transaction id and amount, never by the donor's name.
      console.error(`[kofi] handler FAILED tx=${txId || '?'} amount=${data.amount ?? '?'} ${data.currency || ''} type=${data.type || '?'}: ${e.message} — answered 500 so Ko-fi redelivers`);
      res.status(500).json({ error: 'not processed' });
    }
  }));

  // ── Patreon ───────────────────────────────────────────────────────────────
  // Auth = HMAC-MD5 of the RAW body keyed by the webhook secret, in X-Patreon-
  // Signature. The trigger is in X-Patreon-Event. Body is JSON:API.
  //
  // A delivery this process will not process NOW — the site account that linked this Patreon user is
  // being deleted (config/deletion-in-progress.mjs), or its per-user lock (membership-lock.js) is
  // busy (too many deliveries wait, or another delivery of the same patron holds it) — is answered 503 BEFORE anything of it is written, and
  // nothing of it is kept here: Patreon keeps it. Patreon's documented rule (docs.patreon.com,
  // "Webhooks"): on a failed delivery "we will store the events and make sure none were lost until
  // your server is back up", retried 30 s, 5 min, 15 min, 1 h, 3 h, 1 day and 1 week after the
  // failure; the Webhook resource's `paused` is set "as a result of repeated failed attempts" (the
  // number is not documented) and setting it back to false re-sends what was queued. So a 503 loses
  // nothing; its cost is delay — while a failure is outstanding Patreon queues the webhook's OTHER
  // events too ("If num_consecutive_times_failed is above zero, events are queued"), so every patron
  // waits for the next retry. Both reasons are bounded: a gate refusal lasts while a burst drains
  // (Patreon's first retry is 30 s later), and a deletion attempt ends when the site erase commits
  // (seconds), when it fails, or when web's hourly check ends it as stalled (matrixEraseRetry.ts).
  // After the deletion the redelivery is a new, unlinked patron's (account-erase.js).
  app.post('/webhook/patreon', wrap(async (req, res) => {
    const secret = instanceConfig.get('patreon.webhookSecret') || '';
    const sig = req.get('X-Patreon-Signature') || '';
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const expected = secret ? crypto.createHmac('md5', secret).update(raw).digest('hex') : '';
    if (!secret || !safeEqual(sig, expected)) {
      console.warn('[patreon] bad signature');
      return res.status(401).json({ error: 'unauthorized' });
    }
    const event = req.get('X-Patreon-Event') || '';
    const body = req.body || {};
    // While an update has the front door closed: the member body's needed fields (patreonFields), the
    // trigger, the signature and the delivery's key are kept (nothing written to the database — not the
    // inbox, not the pledge record), and processed through processPatreon once the door opens.
    let kept;
    try { kept = hold.keep('patreon', `patreon:${event}:${sig}`, () => ({ event, body: patreonFields(body), deliveryKey: patreonDeliveryKey(event, raw.toString('utf8')), sig })); }
    catch (e) { return heldWriteFailed(res, `patreon ${event || '?'}`, e); }
    if (kept) return res.json({ ok: true });
    try {
      const out = await processPatreon({ event, body, deliveryKey: patreonDeliveryKey(event, raw.toString('utf8')), sig });
      if (out !== 'done') {
        console.warn(`[patreon] ${event || '?'} member=${journalMember(typeof body?.data?.id === 'string' ? body.data.id : '')} → not processed yet (${out === 'deleting' ? 'the site account that linked it is being deleted' : out.busy}); answered 503 so Patreon redelivers`);
        res.set('Retry-After', '30');
        return res.status(503).json({ error: 'not processed yet — try again later' });
      }
      res.json({ ok: true }); // after the ledger answered — see the header
    } catch (e) {
      // Not acknowledged: Patreon stores and retries a failed delivery. Named by member
      // id and amount, never by name (see the Ko-fi log note).
      const a = body?.data?.attributes || {};
      console.error(`[patreon] handler FAILED event=${event || '?'} member=${journalMember(typeof body?.data?.id === 'string' ? body.data.id : '')} charge=${a.last_charge_status ?? 'none'} cents=${a.currently_entitled_amount_cents ?? a.will_pay_amount_cents ?? a.pledge_amount_cents ?? '?'}: ${e.message} — answered 500 so Patreon redelivers`);
      res.status(500).json({ error: 'not processed' });
    }
  }));

  /** One delivery, whole, under the Patreon user's lock (membership-lock.js): the hold check, the
   *  inbox row, the pledge record and the credit. 'done', or why nothing of it was written:
   *  'deleting' (the linked account is being deleted) or { busy: why } (membership-lock.js: too many
   *  deliveries already wait, or another delivery of this Patreon user held the lock too long). */
  async function processPatreon({ event, body, deliveryKey, sig }) {
    const payer = patreonUserId(body);
    const run = async () => {
      if (payer && (await pool.query(DELETION_IN_FLIGHT_SQL, ['patreon', payer])).rowCount) return 'deleting';
      // The HMAC signature is a per-payload fingerprint → dedupe exact replays in this process. The
      // trigger is a header outside the signed body, so it is part of the key: the same member
      // snapshot sent as members:update and then as members:pledge:create is two deliveries. The
      // pledge's ledger key (patreon-pledges.js) is the durable answer across a restart.
      const out = await replay.run(`patreon:${event}:${sig}`, async () => {
        // The member's ids into web's inbox FIRST — only for a Patreon user a site account links now
        // (patreonInbox) — inside the work the 200 waits for: a failed insert answers 500 and Patreon
        // redelivers (nothing credited yet); a redelivery inserts nothing twice.
        await patreonInbox({ pool, event, body, deliveryKey });
        return pledges.handle(event, body, { sig });
      });
      if (out.replay) console.warn('[patreon] duplicate delivery ignored');
      return 'done';
    };
    if (!payer) return run();
    try {
      return await withMembershipLock(pool, 'patreon', payer, run);
    } catch (e) {
      if (e instanceof MembershipBusy) return { busy: e.message };
      throw e;
    }
  }

  // The kept deliveries' normal paths (money-hold.js applies each once the door is open). Ko-fi's
  // goes through the same replay guard as a live delivery; Patreon's through the same per-user lock
  // and the same pledge chain. Each resolves once the ledger answered, or throws so the line is
  // tried again.
  hold.register('kofi', async ({ data }) => {
    const txId = data.kofi_transaction_id || data.message_id || '';
    await replay.run(txId ? `kofi:${txId}` : '', () => dispatchKofi(data, txId));
  });
  hold.register('patreon', async ({ event, body, deliveryKey, sig }) => {
    const out = await processPatreon({ event, body, deliveryKey, sig });
    if (out !== 'done') {
      const e = new Error('not processed yet');
      e.code = out === 'deleting' ? 'account-being-deleted' : 'patron-busy';
      throw e;
    }
  });

  // Ko-fi's payment → alert.dispatch. Resolves once the ledger has answered.
  async function dispatchKofi(data, txId) {
    // `is_public: false` = the supporter asked Ko-fi to keep them private. Their name and
    // message would otherwise reach every public output — TTS, the overlay, the persisted
    // chat card, the sponsor credit line — and the ledger's username, all of which derive
    // from these two fields, so this is the one place to decide. The money is still
    // credited: privacy changes who is named, not what was paid. 'Anonymous' also gives the
    // ledger row a fresh identity (money.js supportPlatformId).
    const isPrivate = data.is_public === false;
    const username = isPrivate ? 'Anonymous' : (data.from_name || 'Anonymous');
    const amount = parseFloat(data.amount) || 0;
    const currency = (data.currency || 'USD').toUpperCase();
    const message = isPrivate ? '' : (data.message || '');
    const isSub = data.is_subscription_payment === true || data.type === 'Subscription';
    // A shop sale or a commission is a purchase, not support: celebrated, never credited
    // (economics gives these event types a take-home of 0, so no ledger row and no bar/timer).
    const purchase = KOFI_PURCHASE_TYPES[data.type];
    // `eventId` rides into fireStreamEffects' durable ledger dedup.
    if (purchase) {
      await alert.dispatch({ platform: 'kofi', eventType: purchase.eventType, username, amount, currency, message,
        label: purchase.label, eventId: txId || undefined });
    } else if (isSub) {
      const tier = data.tier_name || '';
      const first = data.is_first_subscription_payment === true;
      await alert.dispatch({
        platform: 'kofi', eventType: 'membership', username, amount, currency, message,
        label: (first ? 'subscribed on ko-fi' : 'renewed ko-fi subscription') + (tier ? ' · ' + tier : ''),
        eventId: txId || undefined,
      });
    } else {
      await alert.dispatch({ platform: 'kofi', eventType: 'donation', username, amount, currency, message, label: 'donated on ko-fi', eventId: txId || undefined, grossUSD: economics.toUSD(amount, currency) });
    }
    // No donor name in any log line in this file: the journal is kept, shipped and read far
    // from the people who gave. The transaction id finds the payment in Ko-fi's dashboard.
    console.log(`[kofi] ${purchase ? purchase.eventType : isSub ? 'membership' : 'donation'} tx=${txId || '?'} ${amount} ${currency}`);
  }

  // A paid Patreon pledge → alert.dispatch (patreon-pledges.js decides that it is paid, the amount
  // and the ledger key). Resolves once the ledger has answered.
  async function dispatchPatreon(body, { eventId, cents }) {
    const attrs = body?.data?.attributes || {};
    const currency = (attrs.currency || attrs.pledge_currency || 'USD').toUpperCase();
    // The member's `full_name` is the name on their Patreon account — often a legal name —
    // and is NEVER shown. The only name a patron chose for public display is the included
    // user's `vanity`, when the payload carries it; otherwise they are "A patron".
    const included = Array.isArray(body.included) ? body.included : [];
    const user = included.find((i) => i && i.type === 'user');
    const vanity = typeof user?.attributes?.vanity === 'string' ? user.attributes.vanity.trim() : '';
    const name = vanity || 'A patron';
    // The Patreon USER is who paid: their own identity (resolveOrCreate keys it by this id; a user
    // linked to a site account — site.subscription_accounts — is that person, identity.js), never a
    // name, which two patrons can share.
    const userId = patreonUserId(body);
    const tierObj = included.find((i) => i && (i.type === 'tier' || i.type === 'reward')) || null;
    const tier = tierObj?.attributes?.title || '';
    await alert.dispatch({
      platform: 'patreon', eventType: 'pledge-create', userId: userId || undefined, username: name, cents, currency,
      label: 'joined on patreon' + (tier ? ' · ' + tier : ''),
      // The pledge chain's key: every delivery that reports this pledge paid is the same ledger row.
      eventId,
    });
  }
}

// ── Streamlabs (Socket API) ─────────────────────────────────────────────────
// Outbound socket.io connection; donations arrive as { type:'donation', message:[…] }.
//
// `ready` (the settings layer's first load) is awaited before the token is read: the socket
// reads it ONCE, at connect, so connecting before the load would miss a stored token. The
// { stop } handle is returned at once, and a stop() before the connect cancels it.
function startStreamlabs({ alert, ready = Promise.resolve(), hold = NO_HOLD }) {
  let socket = null;
  let stopped = false;
  // One replay guard for the socket's deliveries and the kept ones (money-hold.js).
  const replay = createReplayGuard();
  hold.register('streamlabs', ({ donation }) => dispatchStreamlabs({ alert, replay, d: donation }).then(() => undefined));
  Promise.resolve(ready).then(() => {
    if (stopped) return;
    socket = connectStreamlabs({ alert, replay, hold });
  }).catch((e) => console.warn('[streamlabs] start:', e.message));
  return {
    stop() {
      stopped = true;
      try { socket?.close(); } catch { /* teardown: an already-closed socket is the state stop() wants */ }
    },
  };
}

function connectStreamlabs({ alert, replay, hold }) {
  const token = instanceConfig.get('streamlabs.socketToken');
  if (!token) { console.warn('[streamlabs] no socket token — skipping'); return null; }
  const socket = io(`https://sockets.streamlabs.com?token=${encodeURIComponent(token)}`, { transports: ['websocket'] });
  socket.on('connect', () => console.log('[streamlabs] socket connected'));
  socket.on('disconnect', (r) => console.warn('[streamlabs] disconnected:', r));
  socket.on('connect_error', (e) => console.warn('[streamlabs] connect error:', e.message));
  socket.on('event', createStreamlabsHandler({ alert, replay, hold }));
  return socket;
}

// The Streamlabs `event` handler. Streamlabs re-emits its donation history on reconnect, so
// each donation's `_id` goes through the replay guard first — the same in-memory guard Ko-fi
// and Patreon have. An id is remembered only once its dispatch has resolved (the ledger
// answered): a dispatch that throws is forgotten, so the next reconnect's replay brings it
// back. alert.js's ledger-first check is the durable answer across a restart. One guard per
// handler, and socket.io keeps one handler across its reconnects.
function createStreamlabsHandler({ alert, replay = createReplayGuard(), hold = NO_HOLD }) {
  return (ev) => {
    try {
      if (!ev || ev.type !== 'donation' || !Array.isArray(ev.message)) return;
      for (const d of ev.message) {
        const id = d && d._id != null ? String(d._id) : '';
        // While an update has the front door closed: kept, applied once it opens. The socket has no
        // acknowledgement, so a write that fails is said loudly; the next reconnect's history replay
        // is the only redelivery there is (the same as a ledger write that fails).
        try {
          if (hold.keep('streamlabs', id ? `streamlabs:${id}` : '', () => ({ donation: streamlabsFields(d) }))) continue;
        } catch (e) {
          console.error(`[money-hold] streamlabs donation id=${id || '?'} could NOT be kept (${(e && e.code) || 'error'}) while the front door is closed — the next reconnect's history replay brings it back`);
          continue;
        }
        dispatchStreamlabs({ alert, replay, d })
          .then((out) => { if (out.replay) console.warn(`[streamlabs] duplicate donation ${id} ignored (history replay)`); })
          .catch((e) => console.warn(`[streamlabs] dispatch FAILED id=${id || '?'} — not remembered, the next reconnect replays it: ${e.message}`));
      }
    } catch (e) { console.warn('[streamlabs] event:', e.message); }
  };
}

/** The fields of a Streamlabs donation its normal path reads (what is kept while the door is closed). */
function streamlabsFields(d) {
  const out = {};
  for (const k of ['_id', 'name', 'from', 'amount', 'currency', 'message']) if (d && d[k] != null) out[k] = d[k];
  return out;
}

/** One Streamlabs donation → alert.dispatch, through the replay guard. Resolves { replay } once the
 *  ledger has answered; rejects when it could not (the guard then forgets the id). */
function dispatchStreamlabs({ alert, replay, d }) {
  const id = d._id != null ? String(d._id) : '';
  const amount = parseFloat(d.amount) || 0;
  const currency = (d.currency || 'USD').toUpperCase();
  return replay.run(id ? `streamlabs:${id}` : '', () => alert.dispatch({
    platform: 'streamlabs', eventType: 'donation', username: d.name || d.from || 'Anonymous',
    amount, currency, message: d.message || '', label: 'donated',
    // Streamlabs re-emits history on reconnect; its per-donation _id is the only
    // stable handle. Fail-open when absent.
    eventId: id || undefined,
    grossUSD: economics.toUSD(amount, currency),
  }).then(() => console.log(`[streamlabs] donation id=${id || '?'} ${amount} ${currency}`))); // no donor name in the journal
}

module.exports = { KOFI_KEPT, PATREON_KEPT_ATTRIBUTES, registerPaymentWebhooks, startStreamlabs, createStreamlabsHandler, safeEqual, createSeenStore, createReplayGuard };
