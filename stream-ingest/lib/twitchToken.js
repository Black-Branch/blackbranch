// The bot's Twitch sign-in: which account this process reads and writes Twitch chat as.
//
// THE CONNECTED ACCOUNT (Admin Panel → Platforms → Twitch, "Bot account"). The site holds its pair and
// renews it (web/app/lib/twitchBot.ts); this process asks the site for the current ACCESS token, over
// the internal secret, before each pass of the platform starter and at every login. A token Twitch
// refused is named by its sha256 in the next ask, which renews it. While an account is connected the
// .env values below are never used. Refused by Twitch = no token: chat is read anonymously until the
// account is reconnected. The site not answering changes nothing: the last answer stands.
//
// THE OLDER PAIR, set by hand in .env, used while no account is connected (or it is not known yet):
//
// Its chat token is minted by twitchtokengenerator.com, so it is bound
// to that site's Twitch app — refresh therefore goes through its API endpoint
// (no Twitch client secret needed here). Twitch user access tokens expire, so
// the vendored chatClient calls the tokenProvider again on every reconnect; the
// first connect is seeded with the .env token and later connects refresh (a
// reconnect almost always means the previous token expired).
//
// SECURITY: that refresh token rides in the URL *path*, not a body. This is forced
// by the provider: POSTing the token in a form/JSON body returns "Refresh token
// required" (the body is ignored); the endpoint only reads it from the path.
// Exposure is limited: the request is HTTPS straight to the token's own issuer (no
// intermediary proxy) and the URL is never logged. Connecting the account ends both the
// dependency and the token in the path.
// Do NOT "fix" this by switching to a body here: this provider won't read it.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { payloadShape } from './logShape.js';
import { recordDelivery } from './api.js';

// The chat bot's own token's refreshes, as a delivery path (stream-api deliveries.js): nobody is told
// when it fails, so every failure is unexplained; two in a row alarm.
const PATH = 'token/twitch-bot';

const refreshUrl = (rt) =>
  `https://twitchtokengenerator.com/api/refresh/${encodeURIComponent(rt)}`;

// Rotations are persisted here (runtime config/ — deploys --exclude it), so a
// restart resumes the CURRENT refresh token instead of resurrecting the .env
// one that rotation may have revoked hours ago. The file records the .env
// value it superseded: if .env no longer matches (a fresh pair was minted by
// hand), the file describes a dead lineage and .env wins.
const statePath = process.env.TWITCH_TOKEN_STATE_PATH
  || fileURLToPath(new URL('../config/twitch-token.json', import.meta.url));

let accessToken = process.env.TWITCH_OAUTH_TOKEN || null;
let refreshToken = process.env.TWITCH_REFRESH_TOKEN || null;
let seeded = Boolean(accessToken); // use the env token as-is on first connect

try {
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  if (state && state.refresh && state.envRefresh === refreshToken) {
    refreshToken = state.refresh;
  }
} catch { /* no persisted rotation yet */ }

function persistRotation(rotated) {
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify({
      refresh: rotated,
      envRefresh: process.env.TWITCH_REFRESH_TOKEN || null,
      rotatedAt: new Date().toISOString(),
    }));
  } catch (err) {
    console.warn('[twitch] could not persist rotated refresh token:', err.message);
  }
}

// ── The connected account ─────────────────────────────────────────────────────────────────────
const ASK_TIMEOUT_MS = 10_000;
/** The site's last answer: `state` unknown (never answered) | none | connected | refused. */
let stored = { state: 'unknown', login: '', connectedAt: '', token: null };
const usingStored = () => stored.state === 'connected' || stored.state === 'refused';
let asks = 0;
let answered = 0;       // the newest ask whose answer was taken: an older one landing later is dropped
let quiet = false;      // "the site did not answer" is said once until it answers again
let loginToken = null;  // the connected account's token the last login used
let refusedLogin = null;

/** Ask the site for the account; `rejected` = a token Twitch refused. Never throws, and an ask that
 *  fails keeps the last answer. */
async function askStored(rejected = null) {
  const n = ++asks;
  try {
    const base = (process.env.WEB_INTERNAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const res = await fetch(`${base}/api/internal/twitch-bot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.STREAM_API_SECRET || ''}` },
      body: JSON.stringify(rejected ? { rejected: createHash('sha256').update(rejected).digest('hex') } : {}),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const a = await res.json();
    const signedIn = a?.state === 'connected' && typeof a.token === 'string' && a.token !== '' && typeof a.login === 'string' && a.login !== '';
    if (!signedIn && a?.state !== 'none' && a?.state !== 'refused') throw new Error('an answer it cannot read');
    if (n < answered) return;
    answered = n;
    quiet = false;
    if (a.state !== stored.state) {
      if (a.state === 'connected') console.log('[twitch] bot account: connected in the Admin Panel');
      else if (a.state === 'refused') console.warn('[twitch] bot account: refused by Twitch — reconnect it in the Admin Panel (Platforms → Twitch)');
      else if (usingStored()) console.log('[twitch] bot account: disconnected');
    }
    stored = { state: a.state, login: String(a.login || '').toLowerCase(), connectedAt: String(a.connectedAt || ''), token: signedIn ? a.token : null };
  } catch (err) {
    if (!quiet) console.warn(`[twitch] bot account: the site did not answer (${err.message})`);
    quiet = true;
  }
}

/** Learn whether an account is connected (the platform starter's `before`).
 *  @returns {Promise<boolean>} false = not known yet, ask again soon */
export async function checkBotAccount() {
  await askStored();
  return stored.state !== 'unknown';
}

/** Which connected account is in use, as one string that changes when it does; '' = none is. */
export function botAccountKey() {
  return usingStored() ? `${stored.login} ${stored.connectedAt}` : '';
}

/** The login this process speaks as on Twitch, lowercase; '' = none. */
export function botLogin() {
  return usingStored() ? stored.login : (process.env.TWITCH_BOT_USERNAME || '').toLowerCase();
}

/** Current access token (shared with the chat client); null = signed in as nobody. */
export function getAccessToken() {
  return usingStored() ? stored.token : accessToken;
}

/** Twitch closed a login with `reason`. When it refused the connected account's token, the next login
 *  asks for another; the older pair is refreshed at every reconnect anyway. */
export function noteLoginFailure(reason) {
  if (loginToken && /login (authentication failed|unsuccessful)|improperly formatted auth|error logging in/i.test(String(reason?.message || reason || ''))) refusedLogin = loginToken;
}

// Single-flight: the poller's 401 retry and the chat client's reconnect
// tokenProvider both land here at expiry — the exact moment both notice at
// once. The provider ROTATES the refresh token on use, so a second concurrent
// call would spend an already-consumed token. Concurrent callers share one
// request; this is not a cache — sequential calls still each refresh.
let inflightRefresh = null;

/** A new access token after Twitch refused `refused`, the token that was sent (the account's current one
 *  may be newer by now); null = signed in as nobody. The older pair is refreshed whatever was sent. */
export async function refreshAccessToken(refused = null) {
  if (usingStored()) {
    await askStored(refused);
    return getAccessToken();
  }
  if (!refreshToken) return accessToken;
  if (inflightRefresh) return inflightRefresh;
  inflightRefresh = (async () => {
    try {
      const res = await fetch(refreshUrl(refreshToken), { signal: AbortSignal.timeout(8000) });
      const data = await res.json();
      if (data && data.token) {
        accessToken = data.token;
        if (data.refresh && data.refresh !== refreshToken) {
          refreshToken = data.refresh;
          persistRotation(data.refresh);
        }
        console.log('[twitch] access token refreshed');
        void recordDelivery(PATH, 'ok');
      } else {
        // Status and keys only: an error body can carry a token or the account's login.
        console.warn(`[twitch] token refresh returned no token: HTTP ${res.status} ${payloadShape(data)}`);
        void recordDelivery(PATH, 'unexplained', { code: `no_token_${res.status}` });
      }
    } catch (err) {
      console.warn('[twitch] token refresh failed:', err.message);
      void recordDelivery(PATH, 'unexplained', { code: 'no_answer' });
    }
    return accessToken;
  })().finally(() => { inflightRefresh = null; });
  return inflightRefresh;
}

// How long a seed token must still have to be used for the first login as it is.
const SEED_MARGIN_S = 300;

/**
 * Is the seed (.env) access token still good for a login? Twitch's validate endpoint answers its
 * remaining life. A refused token (401) or one about to expire is stale; a network failure cannot
 * tell, and is answered "use it".
 * @returns {Promise<boolean>} true = log in with the seed as it is
 */
export async function seedStillValid(token, { fetchImpl = (...a) => fetch(...a) } = {}) {
  try {
    const res = await fetchImpl('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: `OAuth ${token}` }, signal: AbortSignal.timeout(8000) });
    if (res.status === 401) return false;
    if (!res.ok) return true;
    const j = await res.json();
    // expires_in 0 = a token that does not expire.
    const left = Number(j?.expires_in);
    return !(left > 0 && left < SEED_MARGIN_S);
  } catch {
    return true;
  }
}

// tokenProvider for createTwitchChatClient. The first call returns the seed token — refreshed
// FIRST when it has already expired (the .env token outlives its few hours; logging in with it
// fails as "stale token" until a reconnect refreshes it). Subsequent calls (reconnects) refresh
// first.
export async function twitchTokenProvider() {
  loginToken = null;
  if (usingStored()) {
    await askStored(refusedLogin);
    if (stored.token !== refusedLogin) refusedLogin = null; // still the refused one: the site did not answer
    // Still an account of the site's: its token, or nobody while Twitch refuses it. Disconnected
    // meanwhile: the older pair below, if there is one.
    if (usingStored()) {
      loginToken = stored.token;
      return loginToken ? { token: loginToken, identity: { login: stored.login } } : null;
    }
  }
  if (seeded) {
    seeded = false;
    if (refreshToken && accessToken && !(await seedStillValid(accessToken))) {
      console.log('[twitch] the seed access token has expired — refreshing before the first login');
      await refreshAccessToken();
    }
  } else {
    await refreshAccessToken();
  }
  return accessToken ? { token: accessToken, identity: { login: (process.env.TWITCH_BOT_USERNAME || '').toLowerCase() } } : null;
}
