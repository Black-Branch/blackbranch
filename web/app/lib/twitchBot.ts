// The bot's own Twitch account, connected in the Admin Panel. SERVER ONLY.
//
// One truth: the row 'twitch-bot' of site.provider_tokens (v192, v216), sealed (tokenCrypto.ts). This
// file is its only writer and the only one that talks to Twitch about it; the chat reader asks for the
// current ACCESS token over the internal secret (/api/internal/twitch-bot) and never sees the other half.
//
// It uses the install's own Twitch app and the redirect address viewers' links already use, so there
// is nothing new to register at Twitch. The client id and secret are read per call: a pair saved a
// minute ago works without a restart.
//
// `connected_at` names one connection. Every write a renewal makes is conditioned on it, so a renewal
// that finishes late cannot overwrite a new connection or bring a disconnected account back.
//
// No token is ever in a log line, a URL or an error message: failures are named by step and status.
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { decToken, encToken } from "./tokenCrypto.ts";
import { deliveryRecorder } from "./deliveries.ts";
import { instanceString } from "./instanceConfigServer.ts";
import { pkcePair, randomToken } from "./pkce.ts";
import { openState } from "./signedStateCookie.ts";
import { streamApiFetch } from "./streamApi.ts";

const AUTHORIZE_URL = "https://id.twitch.tv/oauth2/authorize";
const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const VALIDATE_URL = "https://id.twitch.tv/oauth2/validate";
const REVOKE_URL = "https://id.twitch.tv/oauth2/revoke";
/** Reading and writing chat, nothing else. */
const SCOPES = ["chat:read", "chat:edit"];

const DEADLINE_MS = 8_000;
/** An access token is renewed this long before Twitch says it ends. */
const RENEW_EARLY_MS = 10 * 60_000;
/** A token renewed this recently that comes back rejected is not renewed again: Twitch is asked whether
 *  the account itself is refused. */
const JUST_RENEWED_MS = 2 * 60_000;
/** How long a caller waits for a renewal another process holds. */
const LEASE_WAIT_MS = 8_000;

// ── The connect flow's sealed state: its own cookie and purpose, so a viewer's link in the same
//    browser (linkState.ts) is never read or cleared by it, nor the other way round. ──────────────
export const TWITCH_BOT_COOKIE = "bb_twitch_bot_state";
export const TWITCH_BOT_PURPOSE = "twitch-bot-connect";
export const TWITCH_BOT_TTL_S = 600;

export type TwitchBotFlow = { state: string; codeVerifier: string; matrixId: string };

/** The state a Connect sealed, or null: forged, expired, another flow's, or out of shape. */
export function readTwitchBotFlow(raw: string | undefined, secrets: string[], now: number = Date.now()): TwitchBotFlow | null {
  const d = openState(TWITCH_BOT_PURPOSE, raw, secrets, TWITCH_BOT_TTL_S * 1000, now) as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return null;
  const { state, codeVerifier, matrixId } = d;
  if (typeof state !== "string" || !state || typeof codeVerifier !== "string" || !codeVerifier || typeof matrixId !== "string" || !matrixId) return null;
  return { state, codeVerifier, matrixId };
}

/** How a connect ended. The Admin Panel's address carries it, so it is one of these words only. */
export type TwitchBotResult = "connected" | "permission" | "channel" | "failed";

export type TwitchBotStatus = { app: boolean; state: "none" | "connected" | "refused"; name: string | null };
/** What the chat reader is told. */
export type TwitchBotToken =
  | { state: "none" }
  | { state: "refused"; login: string; connectedAt: string }
  | { state: "connected"; login: string; connectedAt: string; token: string; expiresAt: string };

/** Twitch could not be asked, or this install's Twitch app was refused: the caller tries later. */
export class TwitchBotLater extends Error {
  constructor(what: string) { super(`twitch bot: ${what}`); this.name = "TwitchBotLater"; }
}

type Http = (url: string, init: RequestInit) => Promise<Response>;
type Answer = { status: number; body: Record<string, unknown> };

export type TwitchBotDeps = {
  pool: Pick<Pool, "query">;
  /** A setting's value, read now. */
  setting: (key: string) => string | null;
  /** The account changed: the chat reader is told to look again. Best effort. */
  changed: () => Promise<unknown>;
  http?: Http;
  now?: () => number;
  log?: Pick<Console, "warn" | "log">;
};

type Row = { gen: string; accountId: string; name: string; access: string | null; refresh: string | null; expiresAt: number; refreshedAt: number | null; refused: boolean };

const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const lifeMs = (v: unknown) => (typeof v === "number" && v > 0 ? v : 3600) * 1000;
const login = (v: string | null) => (v ?? "").trim().replace(/^[@#]+/, "").toLowerCase();

/** @test-only exported so twitchBot.db.test.ts drives it with a scripted Twitch; the site's one is twitchBot() below. */
export function createTwitchBot(deps: TwitchBotDeps) {
  const http = deps.http ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? console;
  const { pool } = deps;
  const record = deliveryRecorder((sql, p) => pool.query(sql, p), (l) => log.warn(l));
  /** Connected anew, or disconnected: whatever alarm the sign-in before it left is over. */
  const alarmOver = () => record("token/twitch-bot", "ok");

  /** One request to Twitch; null = no answer. The body is read here and never logged. */
  async function ask(url: string, init: RequestInit): Promise<Answer | null> {
    try {
      const res = await http(url, { ...init, redirect: "error", signal: AbortSignal.timeout(DEADLINE_MS) });
      const body = (await res.json().catch(() => null)) as unknown;
      return { status: res.status, body: body && typeof body === "object" ? (body as Record<string, unknown>) : {} };
    } catch { return null; }
  }
  const post = (url: string, fields: Record<string, string>) =>
    ask(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

  function app(): { id: string; secret: string } | null {
    const id = deps.setting("twitch.clientId");
    const secret = deps.setting("twitch.clientSecret");
    return id && secret ? { id, secret } : null;
  }

  /** Take a token back at Twitch. Best effort: the account's owner can always do it there. */
  async function revoke(token: string | null): Promise<void> {
    const id = deps.setting("twitch.clientId");
    if (!token || !id) return;
    const r = await post(REVOKE_URL, { client_id: id, token });
    if (r?.status !== 200) log.warn(`[twitch-bot] revoke: ${r ? r.status : "no answer"}`);
  }

  async function read(): Promise<Row | null> {
    const { rows } = await pool.query<{ gen: string | null; account_id: string | null; account_name: string | null; access_token: string | null; refresh_token: string | null; expires_at: Date | null; refreshed_at: Date | null; refused_at: Date | null }>(
      `SELECT connected_at::text AS gen, account_id, account_name, access_token, refresh_token, expires_at, refreshed_at, refused_at
         FROM site.provider_tokens WHERE provider = 'twitch-bot'`);
    const r = rows[0];
    if (!r?.gen) return null;
    const refresh = decToken(r.refresh_token);
    return {
      gen: r.gen, accountId: r.account_id ?? "", name: r.account_name ?? "", access: decToken(r.access_token), refresh,
      expiresAt: r.expires_at ? r.expires_at.getTime() : 0, refreshedAt: r.refreshed_at ? r.refreshed_at.getTime() : null,
      // A pair this site can no longer open cannot be renewed either: reconnecting is the way.
      refused: r.refused_at !== null || !refresh,
    };
  }

  function answer(row: Row | null): TwitchBotToken {
    if (!row) return { state: "none" };
    if (row.refused || !row.access) return { state: "refused", login: row.name, connectedAt: row.gen };
    return { state: "connected", login: row.name, connectedAt: row.gen, token: row.access, expiresAt: new Date(row.expiresAt).toISOString() };
  }
  /** Nothing to renew: no account, a refused one, or a token with time left that nobody rejected. */
  const settled = (row: Row | null, rejected?: string) =>
    !row || row.refused || (!!row.access && row.expiresAt - RENEW_EARLY_MS > now() && sha256(row.access) !== rejected);

  /** What the Connect button needs: Twitch's address and the state to seal; null while no app is saved. */
  function begin(matrixId: string, redirectUri: string): { authorizationUrl: string; flow: TwitchBotFlow } | null {
    const a = app();
    if (!a) return null;
    const { codeVerifier, codeChallenge } = pkcePair();
    const state = randomToken(16);
    const u = new URL(AUTHORIZE_URL);
    for (const [k, v] of Object.entries({
      client_id: a.id, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.join(" "), state,
      code_challenge: codeChallenge, code_challenge_method: "S256",
      // The browser is signed in to Twitch as the streamer; without this Twitch would not ask who connects.
      force_verify: "true",
    })) u.searchParams.set(k, v);
    return { authorizationUrl: u.toString(), flow: { state, codeVerifier, matrixId } };
  }

  /** Twitch's code → the stored pair and the account's name. Anything refused is revoked and not stored. */
  async function finish(code: string, codeVerifier: string, redirectUri: string): Promise<TwitchBotResult> {
    const a = app();
    if (!a) return "failed";
    const got = await post(TOKEN_URL, { grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: redirectUri, client_id: a.id, client_secret: a.secret });
    const access = str(got?.body.access_token);
    if (got?.status !== 200 || !access) {
      log.warn(`[twitch-bot] connect: token exchange ${got ? got.status : "no answer"}`);
      return "failed";
    }
    const refuse = async (why: TwitchBotResult, words: string) => {
      log.warn(`[twitch-bot] connect refused: ${words}`);
      await revoke(access);
      return why;
    };
    const refresh = str(got.body.refresh_token);
    if (!refresh) return refuse("failed", "no refresh token came back");
    const who = await ask(VALIDATE_URL, { headers: { Authorization: `OAuth ${access}` } });
    const id = str(who?.body.user_id);
    const name = login(str(who?.body.login));
    if (who?.status !== 200 || !id || !name || who.body.client_id !== a.id) return refuse("failed", `validate ${who ? who.status : "no answer"}`);
    const granted = Array.isArray(who.body.scopes) ? who.body.scopes : [];
    if (SCOPES.some((s) => !granted.includes(s))) return refuse("permission", "a chat permission is missing");
    // The channel's own account as the bot would make the bot ignore everything the streamer says.
    if (id === deps.setting("platform.twitch.broadcasterId") || name === login(deps.setting("platform.twitch.channel"))) {
      return refuse("channel", "the channel's account");
    }
    let old: { account_id: string | null; access_token: string | null } | undefined;
    try {
      old = (await pool.query<{ account_id: string | null; access_token: string | null }>(
        `WITH old AS (SELECT account_id, access_token FROM site.provider_tokens WHERE provider = 'twitch-bot'),
              put AS (INSERT INTO site.provider_tokens (provider, account_id, account_name, access_token, refresh_token, expires_at, connected_at)
                      VALUES ('twitch-bot', $1, $2, $3, $4, $5, clock_timestamp())
                      ON CONFLICT (provider) DO UPDATE SET account_id = EXCLUDED.account_id, account_name = EXCLUDED.account_name,
                        access_token = EXCLUDED.access_token, refresh_token = EXCLUDED.refresh_token, expires_at = EXCLUDED.expires_at,
                        connected_at = EXCLUDED.connected_at, updated_at = now(), refreshed_at = NULL, refused_at = NULL, renewing_until = NULL)
         SELECT account_id, access_token FROM old`,
        [id, name, encToken(access), encToken(refresh), new Date(now() + lifeMs(got.body.expires_in))])).rows[0];
    } catch (e) {
      return refuse("failed", `not stored (${e instanceof Error ? e.name : "error"})`);
    }
    if (old && old.account_id !== id) await revoke(decToken(old.access_token));
    log.log("[twitch-bot] connected");
    await alarmOver();
    await deps.changed();
    return "connected";
  }

  async function status(): Promise<TwitchBotStatus> {
    const row = await read();
    return { app: app() !== null, state: !row ? "none" : row.refused ? "refused" : "connected", name: row?.name ?? null };
  }

  let renewing: Promise<void> | null = null;

  /** The current access token, renewed first when it is about to end or is the one `rejected` (a sha256)
   *  names. Throws TwitchBotLater when it cannot be had right now. */
  async function token(rejected?: string): Promise<TwitchBotToken> {
    const row = await read();
    if (settled(row, rejected)) return answer(row);
    renewing ??= renew(row!, rejected).finally(() => { renewing = null; });
    let later: unknown = null;
    await renewing.catch((e: unknown) => { later = e; });
    const after = await read();
    // Not renewed, but the token still has minutes left and nobody rejected it: it is good until then.
    if (later && after && !after.refused && !(after.access && after.expiresAt > now() && sha256(after.access) !== rejected)) throw later;
    return answer(after);
  }

  /** One renewal: single-flight here, a lease on the row across processes, no lock held while Twitch
   *  is asked. The caller reads the row afterwards for what came of it. */
  async function renew(first: Row, rejected?: string): Promise<void> {
    const { gen } = first;
    const refuse = async (code: string) => {
      const put = await pool.query(`UPDATE site.provider_tokens SET refused_at = $2, renewing_until = NULL, updated_at = now() WHERE provider = 'twitch-bot' AND connected_at = $1::timestamptz`, [gen, new Date(now())]);
      if (!put.rowCount) return; // disconnected or reconnected meanwhile: this refusal is about nobody's account
      log.warn("[twitch-bot] Twitch refused the account: it has to be reconnected in the Admin Panel");
      // Nobody else is told and nothing asks again, so the first one alarms.
      void record("token/twitch-bot", "unexplained", { code, noRetry: true });
    };
    const lease = await pool.query(
      `UPDATE site.provider_tokens SET renewing_until = now() + interval '30 seconds'
        WHERE provider = 'twitch-bot' AND connected_at = $1::timestamptz AND (renewing_until IS NULL OR renewing_until < now()) RETURNING 1`, [gen]);
    if (!lease.rowCount) {
      for (let waited = 0; waited < LEASE_WAIT_MS; waited += 250) {
        await new Promise((r) => setTimeout(r, 250));
        const theirs = await read();
        if (theirs?.gen !== gen || settled(theirs, rejected)) return;
      }
      throw new TwitchBotLater("another renewal did not finish");
    }
    const release = () => pool.query(`UPDATE site.provider_tokens SET renewing_until = NULL WHERE provider = 'twitch-bot' AND connected_at = $1::timestamptz`, [gen]);
    try {
      // Read again under the lease: another process may have renewed between the first read and it.
      const row = await read();
      if (!row || row.gen !== gen || settled(row, rejected)) { await release(); return; }
      if (row.access && sha256(row.access) === rejected && row.refreshedAt !== null && now() - row.refreshedAt < JUST_RENEWED_MS) {
        // Renewing again would loop. Twitch says which it is: 401 = the account; anything else, or no
        // answer = a fault that passes, and the token stands.
        const v = await ask(VALIDATE_URL, { headers: { Authorization: `OAuth ${row.access}` } });
        if (v?.status === 401) await refuse("rejected_after_renewal");
        else await release();
        return;
      }
      const a = app();
      if (!a) throw new TwitchBotLater("no Twitch app is saved");
      const r = await post(TOKEN_URL, { grant_type: "refresh_token", refresh_token: row.refresh!, client_id: a.id, client_secret: a.secret });
      // 400 is also a wrong client id: only one that names the refresh token is about the account.
      if (r && (r.status === 401 || (r.status === 400 && /refresh token/i.test(str(r.body.message) ?? "")))) {
        await refuse(`refused_${r.status}`);
        return;
      }
      const access = r?.status === 200 ? str(r.body.access_token) : null;
      if (!r || !access) {
        const code = !r ? "no_answer" : r.status === 200 ? "no_token" : `http_${r.status}`;
        void record("token/twitch-bot", "unexplained", { code });
        throw new TwitchBotLater(`renewal: ${code}`);
      }
      const put = await pool.query(
        `UPDATE site.provider_tokens SET access_token = $2, refresh_token = $3, expires_at = $4, refreshed_at = $5, updated_at = now(), renewing_until = NULL
          WHERE provider = 'twitch-bot' AND connected_at = $1::timestamptz`,
        [gen, encToken(access), encToken(str(r.body.refresh_token) ?? row.refresh), new Date(now() + lifeMs(r.body.expires_in)), new Date(now())]);
      if (!put.rowCount) {
        // Disconnected, or another account connected, while Twitch was asked: this token is nobody's.
        if ((await read())?.accountId !== row.accountId) await revoke(access);
        return;
      }
      void record("token/twitch-bot", "ok");
      log.log("[twitch-bot] access token renewed");
    } catch (e) {
      await release().catch(() => {});
      throw e;
    }
  }

  /** Forget the account and tell Twitch. A token that has run out is renewed first when it can be:
   *  Twitch revokes live tokens only. */
  async function disconnect(): Promise<void> {
    await token().catch(() => {});
    const { rows } = await pool.query<{ access_token: string | null }>(`DELETE FROM site.provider_tokens WHERE provider = 'twitch-bot' RETURNING access_token`);
    if (!rows[0]) return;
    log.log("[twitch-bot] disconnected");
    await alarmOver();
    await deps.changed();
    await revoke(decToken(rows[0].access_token));
  }

  return { begin, finish, status, token, disconnect };
}

export type TwitchBot = ReturnType<typeof createTwitchBot>;

let bound: TwitchBot | null = null;
/** The site's one, on the settings and the site's pool (made on first use; dynamic so plain
 *  `node --test` can load this file without the pool). */
export async function twitchBot(): Promise<TwitchBot> {
  if (!bound) {
    const { default: pool } = await import("../../lib/db.ts");
    bound = createTwitchBot({
      pool,
      setting: instanceString,
      // stream-api answers this with the frame stream-ingest re-reads on; its 5-minute re-read is the backstop.
      changed: () => streamApiFetch("/config/reload", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys: ["platform.twitch.channel"] }),
      }).catch(() => null),
    });
  }
  return bound;
}
