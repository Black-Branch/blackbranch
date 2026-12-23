// A paid read-aloud or sound clip whose buyer was told it was accepted, and that then did not play
// (tts.js: the rig page went away while it waited, the audio satellite did not confirm it, or the
// shutdown's drain could not reach it; sounds.js: the satellite did not confirm it, or it failed):
// web is asked to give the coins back, POST /api/internal/coins/refund-unplayed { spendId } by the
// internal secret at WEB_INTERNAL_URL. Web refunds only the live read-aloud or sound spend row with
// that ref, for that row's own amount and owner, once; the caller names nothing else.
// Tried over about a minute. Still failing: one journal line naming the spend and a deliveries
// failure on path coins/refund-unplayed, so the delivery alarm sees it.

'use strict';

const PATH = 'coins/refund-unplayed';
// The first try at once, the last about a minute later.
const RETRY_DELAYS_MS = [0, 5000, 20000, 40000];
const WEB_TIMEOUT_MS = 5000;

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (t.unref) t.unref(); });

/** web's internal route. Answers true when web took it (a missing row included: nothing to give). */
async function defaultPost(spendId) {
  const base = (process.env.WEB_INTERNAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const res = await fetch(`${base}/api/internal/coins/refund-unplayed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.STREAM_API_SECRET || ''}` },
    body: JSON.stringify({ spendId }),
    redirect: 'error',
    signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
  });
  return res.ok;
}

/**
 * @param {{ post?: (spendId: string) => Promise<boolean>, record?: Function, log?: Pick<Console,'warn'>,
 *           delays?: number[], wait?: (ms: number) => Promise<void> }} [o]  all but `record` for tests
 * @returns {(spendId: string) => Promise<boolean>} resolves with the FIRST try's result (the shutdown
 *   drain waits for that much); the later tries go on by themselves.
 */
function createRefundUnplayed({ post = defaultPost, record = () => {}, log = console, delays = RETRY_DELAYS_MS, wait = sleep } = {}) {
  const attempt = (spendId) => post(spendId).then((ok) => ok === true, () => false);
  return function refundUnplayed(spendId) {
    if (!spendId) {
      log.warn('[refund] paid read-aloud or sound clip not played and has no spend to refund');
      return Promise.resolve(false);
    }
    const first = attempt(spendId);
    void (async () => {
      let ok = await first;
      for (let i = 1; !ok && i < delays.length; i++) {
        await wait(delays[i]);
        ok = await attempt(spendId);
      }
      if (ok) { void record(PATH, 'ok', { ref: spendId }); return; }
      log.warn(`[refund] paid read-aloud or sound clip not played and its refund failed: spend ${spendId}`);
      void record(PATH, 'unexplained', { code: 'refund_failed', ref: spendId, noRetry: true });
    })();
    return first;
  };
}

module.exports = { createRefundUnplayed };
