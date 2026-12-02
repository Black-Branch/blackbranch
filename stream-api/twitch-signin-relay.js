'use strict';
// The Twitch sign-in relay — "Continue with Twitch" (sign-in providers, ADR 0154).
//
// WHY IT EXISTS. Twitch's token answer carries `scope` as a LIST (["openid","user:read:email"]);
// RFC 6749 5.1 names a space-separated string, and the sign-in service (MAS 1.26) reads only the
// string: every Twitch callback failed with "invalid type: sequence, expected a string" and a 500.
// Twitch always sends the list (it needs `openid` for the id token), and no MAS release reads it.
// So MAS's Twitch provider is given this route as its `token_endpoint` (install/matrix/render.sh):
// the form MAS sends goes on to Twitch unchanged, and Twitch's answer comes back with ONE change, a
// list `scope` joined by spaces. The id token is untouched: MAS still checks it against Twitch's
// keys, its issuer, audience and nonce, and the access token's hash — this relay cannot vouch for
// anything, only reshape one field.
//
// NOT AN OPEN RELAY. MAS cannot send STREAM_API_SECRET, so the route sits outside requireInternal;
// what it demands instead:
//   • the body's client_id AND client_secret equal THIS install's saved Twitch pair (both compared,
//     constant time) — only the sign-in service holds it; nothing is forwarded without it;
//   • grant_type authorization_code only; each checked field exactly once (what is checked is what
//     Twitch reads);
//   • it came straight from the internal network: a request carrying a forwarding header came
//     through the front door (caddy and Cloudflare's tunnel both set CF-Connecting-IP), and one
//     carrying Sec-Fetch-Site came from a browser — both refused;
//   • a form body of at most MAX_BODY bytes, read within BODY_MS; one destination, the constant
//     TWITCH_TOKEN_URL (never anything from the request), no redirect followed; a total deadline
//     on Twitch's answer and a cap on its size; calls in flight capped; refused attempts per
//     address capped (never a request carrying the pair: MAS is one address for every sign-in).
// Refusals are fixed sentences in OAuth's error shape (MAS shows a failed sign-in either way).
// NOTHING of the body or of Twitch's answer is logged: they hold the code, the client secret and
// the person's tokens. A log line names the outcome only.

const crypto = require('crypto');

const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const RELAY_PATH = '/signin/twitch/token';

const DEFAULTS = {
  maxBody: 8 * 1024,       // MAS's form is well under 1 KiB
  bodyMs: 5_000,           // to read that body
  deadlineMs: 15_000,      // Twitch's answer, whole (MAS itself gives up at 60 s)
  maxAnswer: 64 * 1024,    // Twitch's answer is ~1.5 KiB with the id token
  perAddress: 30,          // REFUSED attempts per address per window (a request with the pair is never counted)
  windowMs: 60_000,
  maxAddresses: 1024,      // the attempt table's size
  maxInFlight: 8,          // calls to Twitch at once
};

const SAY = {
  front: [403, 'access_denied', 'This address answers the sign-in service only.'],
  form: [400, 'invalid_request', 'The request must be a form.'],
  large: [413, 'invalid_request', 'The request is too large.'],
  slow: [408, 'invalid_request', 'The request took too long to arrive.'],
  twice: [400, 'invalid_request', 'A field was given more than once.'],
  grant: [400, 'unsupported_grant_type', 'Only the authorization code grant is relayed.'],
  unset: [503, 'temporarily_unavailable', 'Twitch sign-in is not set up on this server.'],
  pair: [401, 'invalid_client', 'This is not the Twitch app this server signs in with.'],
  rate: [429, 'slow_down', 'Too many sign-in attempts from this address; try again in a minute.'],
  busy: [503, 'temporarily_unavailable', 'Too many sign-ins at once; try again.'],
  noAnswer: [502, 'temporarily_unavailable', 'Twitch did not answer in time.'],
  unreadable: [502, 'temporarily_unavailable', 'Twitch\'s answer could not be read.'],
};

/** Equal, in constant time over a fixed-length digest (no length leak). Both sides are always hashed. */
function sameText(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

/** Twitch's answer with a list `scope` made RFC 6749's space-separated string; anything else as it is. */
function normaliseScope(answer) {
  if (!Array.isArray(answer.scope) || !answer.scope.every((s) => typeof s === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(s))) return answer;
  return { ...answer, scope: answer.scope.join(' ') };
}

/** The body as text, at most `max` bytes, within `ms`; null + why otherwise. */
function readBody(req, max, ms) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0; let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => { finish({ why: 'slow' }); req.destroy(); }, ms);
    const declared = Number(req.get('content-length'));
    if (Number.isFinite(declared) && declared > max) { finish({ why: 'large' }); req.resume(); return; }
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { finish({ why: 'large' }); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => finish({ text: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => finish({ why: 'slow' }));
  });
}

/** Twitch's answer text, at most `max` bytes; null when larger. */
async function readCapped(response, max) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {object} o
 * @param {() => {clientId: string|null, clientSecret: string|null}} o.pair  this install's saved Twitch
 *        pair, read on EVERY request (a saved change applies at once, as MAS's re-rendered config does)
 * @param {typeof fetch} [o.fetchImpl]
 */
function createTwitchSigninRelay({ pair, fetchImpl = fetch, limits = {}, log = console, now = Date.now } = {}) {
  const L = { ...DEFAULTS, ...limits };
  const attempts = new Map(); // address → { start, n }
  let inFlight = 0;
  const lastLog = new Map();  // outcome → ms: a flood of junk is one line a minute per outcome
  function note(outcome) {
    const t = now();
    if (outcome !== 'relayed' && t - (lastLog.get(outcome) || 0) < 60_000) return;
    lastLog.set(outcome, t);
    log.log(`[twitch-signin] ${outcome}`);
  }

  function counted(address) {
    const t = now();
    let a = attempts.get(address);
    if (!a || t - a.start >= L.windowMs) {
      if (!a && attempts.size >= L.maxAddresses) {
        for (const [k, v] of attempts) if (t - v.start >= L.windowMs) attempts.delete(k);
        if (attempts.size >= L.maxAddresses) attempts.delete(attempts.keys().next().value);
      }
      a = { start: t, n: 0 };
      attempts.set(address, a);
    }
    a.n += 1;
    return a.n <= L.perAddress;
  }

  function say(res, key, outcome) {
    const [status, error, words] = SAY[key];
    note(`refused: ${outcome || key} (${status})`);
    res.status(status).set({ 'Cache-Control': 'no-store', 'X-Signin-Relay': 'refused' }).json({ error, error_description: words });
  }

  // A refusal of a request that does not carry this install's pair: counted per address, and past the
  // cap answered "slow down" instead. A request WITH the pair is never counted — MAS is one address, so
  // a busy night (a raid, many people pressing "Continue with Twitch" in a minute) must never trip it,
  // and junk sent from MAS's own address cannot lock the real caller out either: the pair is checked
  // before anything is counted.
  function refuse(req, res, key, outcome) {
    if (!counted(req.socket.remoteAddress || '?')) return say(res, 'rate');
    return say(res, key, outcome);
  }

  async function handle(req, res) {
    if (req.get('cf-connecting-ip') != null || req.get('x-forwarded-for') != null || req.get('forwarded') != null) return refuse(req, res, 'front', 'came through the front door');
    if (req.get('sec-fetch-site') != null) return refuse(req, res, 'front', 'a browser');
    if (!req.is('application/x-www-form-urlencoded')) return refuse(req, res, 'form');
    const got = await readBody(req, L.maxBody, L.bodyMs);
    if (got.why) return refuse(req, res, got.why);
    const form = new URLSearchParams(got.text);

    let ours;
    try { ours = pair() || {}; } catch { ours = {}; }
    if (!ours.clientId || !ours.clientSecret) return refuse(req, res, 'unset');
    // Both halves compared, always, in constant time — and before any counting.
    const idOk = sameText(form.get('client_id') ?? '', ours.clientId);
    const secretOk = sameText(form.get('client_secret') ?? '', ours.clientSecret);
    if (!(idOk && secretOk)) return refuse(req, res, 'pair', 'not this server\'s Twitch pair');
    for (const f of ['grant_type', 'code', 'client_id', 'client_secret']) if (form.getAll(f).length > 1) return refuse(req, res, 'twice');
    if (form.get('grant_type') !== 'authorization_code') return refuse(req, res, 'grant');

    if (inFlight >= L.maxInFlight) return say(res, 'busy');
    inFlight += 1;
    let status; let text;
    try {
      const signal = AbortSignal.timeout(L.deadlineMs);
      const r = await fetchImpl(TWITCH_TOKEN_URL, {
        method: 'POST', redirect: 'error', signal, body: got.text,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      });
      status = r.status;
      // The deadline covers the answer's body too: the same signal aborts a stalled read.
      text = await readCapped(r, L.maxAnswer);
    } catch {
      return say(res, 'noAnswer', 'Twitch did not answer');
    } finally {
      inFlight -= 1;
    }
    if (text === null) return say(res, 'unreadable', 'Twitch\'s answer was too large');
    let answer;
    try { answer = JSON.parse(text); } catch { answer = undefined; }
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return say(res, 'unreadable', `Twitch's answer (${status}) was not a JSON object`);
    note(`relayed: Twitch answered ${status}`);
    res.status(status).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Signin-Relay': 'twitch' }).json(normaliseScope(answer));
  }

  return { handle };
}

/** Mounted by index.js — outside requireInternal on purpose (the header above says what guards it). */
function registerTwitchSigninRelay(app, { wrap, relay }) {
  app.post('/signin/twitch/token', wrap((req, res) => relay.handle(req, res)));
}

module.exports = { createTwitchSigninRelay, registerTwitchSigninRelay, normaliseScope, TWITCH_TOKEN_URL, RELAY_PATH };
