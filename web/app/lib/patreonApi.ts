// Patreon's API v2, as this site uses it (task 71, "Link Patreon"). SERVER ONLY.
//
// Two tokens, two jobs (docs.patreon.com, "OAuth" and "Clients and API Keys"):
//   • A PATRON's token — from "Link Patreon", scope `identity` only — answers one question, once:
//     which Patreon user is this, and which membership of THIS campaign is theirs. (With `identity`
//     alone, Patreon lists the user's membership to the client owner's own campaign and no other.)
//     It is never stored (spec D14).
//   • The CREATOR's token (the client's page shows the creator's access and refresh tokens; they
//     carry every v2 scope) reads the campaign's members — every membership state the site acts on
//     is read with it, so "what Patreon says now" has one reader. It is read-only use: this file
//     never writes to Patreon. Patreon renews it by its refresh token and hands back a NEW refresh
//     token each time, so the renewed pair is kept in site.provider_tokens (v192), encrypted; the
//     setting `patreon.creatorRefreshToken` is only the first one (a new one pasted there starts
//     the row again).
//
// Every call: one at a time, at least SPACING_MS apart (Patreon allows 100 requests a minute per
// token and blocks a client for 30 minutes after 2,000 4xx in 10 minutes), a total deadline of
// DEADLINE_MS including the body, and a body cap of MAX_BYTES. An error a person might see is one
// of the fixed sentences in patreonLink.ts, never Patreon's text.
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { decToken, encToken } from "./tokenCrypto.ts";
import { instanceString } from "./instanceConfigServer.ts";
import { deliveryRecorder } from "./deliveries.ts";
import type { PatreonMember } from "./subscriptions/patreonRecords.ts";
import { OAUTH_ERROR_CODES, type OAuthErrorCode } from "./subscriptions/patreonSetup.ts";

const ORIGIN = "https://www.patreon.com";
const API = `${ORIGIN}/api/oauth2/v2`;
const TOKEN_URL = `${ORIGIN}/api/oauth2/token`;
const AUTHORIZE_URL = `${ORIGIN}/oauth2/authorize`;
const DEADLINE_MS = 10_000;
const MAX_BYTES = 4 * 1024 * 1024;
const SPACING_MS = 650;
/** A creator access token is renewed this long before Patreon says it ends. */
const RENEW_EARLY_MS = 10 * 60 * 1000;

const MEMBER_FIELDS = "patron_status,last_charge_status,last_charge_date,next_charge_date,pledge_cadence,is_free_trial,is_gifted";
const MEMBER_QUERY = `include=currently_entitled_tiers,user,campaign&fields%5Bmember%5D=${MEMBER_FIELDS}&fields%5Btier%5D=title`;
const ID = /^[A-Za-z0-9-]{1,64}$/;

/** Patreon could not be asked right now (network, a 5xx, a 429, a deadline, an oversized reply):
 *  the caller retries later. */
export class PatreonUnavailable extends Error {
  constructor(what: string) { super(`patreon: ${what}`); this.name = "PatreonUnavailable"; }
}
/** Too many calls already wait for Patreon in this lane: refused at once (patreonApi's queue).
 *  @test-only exported so patreonApi.test.ts can name it; callers treat it as PatreonUnavailable (its base). */
export class PatreonBusy extends PatreonUnavailable {
  constructor() { super("busy — too many calls waiting"); this.name = "PatreonBusy"; }
}

/** Who a call is for: the creator token's renewal, the site's own work, or a viewer's request. */
export type Lane = "token" | "background" | "viewer";
/** How many calls may WAIT in each lane (one runs at a time across all of them). */
const LANE_MAX: Record<Lane, number> = { token: 2, background: 64, viewer: 8 };

/** Patreon answered and refused (a 4xx other than 404/429): retrying the same thing will not help.
 *  `siteWide`: the refusal is of the client, the creator's token or the campaign — every read fails
 *  until the owner fixes it; otherwise it is one member's. `code`: Patreon's OAuth error code when
 *  its answer carried one of the fixed ones (`invalid_grant` = the refresh token, `invalid_client` =
 *  the client id or secret), in the message too, so the journal line names it; never its free text. */
export class PatreonRefused extends Error {
  readonly status: number;
  readonly what: string;
  readonly siteWide: boolean;
  readonly code: OAuthErrorCode | null;
  constructor(what: string, status: number, siteWide = false, code: OAuthErrorCode | null = null) {
    super(`patreon: ${what} refused (${status}${code ? ` ${code}` : ""})`);
    this.name = "PatreonRefused"; this.status = status; this.what = what; this.siteWide = siteWide; this.code = code;
  }
}

/** A refusal raised while getting the creator's token or the campaign, as site-wide. */
function siteWide(e: unknown): unknown {
  return e instanceof PatreonRefused && !e.siteWide ? new PatreonRefused(e.what, e.status, true, e.code) : e;
}

/** The OAuth error code of a refusal's body — one of the fixed codes, else null. */
function oauthCode(text: string): OAuthErrorCode | null {
  try {
    const v = (JSON.parse(text) as { error?: unknown } | null)?.error;
    return typeof v === "string" && (OAUTH_ERROR_CODES as readonly string[]).includes(v) ? (v as OAuthErrorCode) : null;
  } catch { return null; }
}

export type PatreonHttp = (url: string, init: RequestInit) => Promise<Response>;
export type PatreonTier = { id: string; title: string; amountCents: number | null; published: boolean };

/** The authorize URL for "Link Patreon": scope `identity`, nothing more. Patreon documents no PKCE;
 *  the `state` is bound to the site session by the caller (patreonLink.ts). */
export function patreonAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const u = new URL(AUTHORIZE_URL);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("scope", "identity");
  u.searchParams.set("state", state);
  return u.toString();
}

/** The body as text, refusing more than `max` bytes, counted while it is read. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new PatreonUnavailable("reply too large");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); throw new PatreonUnavailable("reply too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

type JsonApiRef = { id?: unknown; type?: unknown };
type JsonApiResource = { id?: unknown; type?: unknown; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: JsonApiRef | JsonApiRef[] | null }> };

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const refId = (r: JsonApiResource, rel: string): string | null => {
  const d = r.relationships?.[rel]?.data;
  return d && !Array.isArray(d) && typeof d.id === "string" && ID.test(d.id) ? d.id : null;
};
const refIds = (r: JsonApiResource, rel: string): string[] => {
  const d = r.relationships?.[rel]?.data;
  return Array.isArray(d) ? d.map((x) => x?.id).filter((x): x is string => typeof x === "string" && ID.test(x)) : [];
};

/** A JSON:API member resource as the fields this site keeps — nothing else of it (no name, no
 *  email, no note) leaves this function. null when it is not a member.
 *  @test-only exported so patreonApi.test.ts pins what is kept; getMember and listMembers (this file) call it. */
export function parseMember(r: JsonApiResource | null | undefined): PatreonMember | null {
  if (!r || r.type !== "member" || typeof r.id !== "string" || !ID.test(r.id)) return null;
  const a = r.attributes ?? {};
  const cadence = typeof a.pledge_cadence === "number" && Number.isInteger(a.pledge_cadence) ? a.pledge_cadence : null;
  return {
    memberId: r.id, userId: refId(r, "user"), campaignId: refId(r, "campaign"),
    patronStatus: str(a.patron_status), lastChargeStatus: str(a.last_charge_status),
    lastChargeDate: str(a.last_charge_date), nextChargeDate: str(a.next_charge_date),
    pledgeCadence: cadence, isFreeTrial: a.is_free_trial === true, isGifted: a.is_gifted === true,
    tierIds: refIds(r, "currently_entitled_tiers"),
  };
}

export type PatreonApiDeps = {
  http?: PatreonHttp;
  /** Where the renewed creator token is kept (site.provider_tokens). */
  pool: Pick<Pool, "connect" | "query">;
  clientId: () => string | null;
  clientSecret: () => string | null;
  /** The setting's creator refresh token: the first one, or a new one the owner pasted. */
  seedRefreshToken: () => string | null;
  now?: () => number;
  spacingMs?: number;
  deadlineMs?: number;
  log?: Pick<Console, "warn" | "log">;
};

/** @test-only exported so patreonApi.test.ts drives it with a scripted Patreon and its own pool;
 *  the site's one client is patreonApi() below, made from it. */
export function createPatreonApi(deps: PatreonApiDeps) {
  const http = deps.http ?? ((url, init) => fetch(url, init));
  const now = deps.now ?? (() => Date.now());
  const spacing = deps.spacingMs ?? SPACING_MS;
  const deadline = deps.deadlineMs ?? DEADLINE_MS;
  const log = deps.log ?? console;

  // One call at a time, SPACING_MS apart, from three bounded lanes taken in order: the creator
  // token's renewal, then the site's own work (the drain, the sweep), then calls a viewer started
  // (a link callback, Check again). A lane that is full refuses at once with PatreonBusy — nobody
  // waits forever, and viewers can never queue the site's own reads out.
  const lanes: Record<Lane, Array<() => Promise<void>>> = { token: [], background: [], viewer: [] };
  const ORDER: readonly Lane[] = ["token", "background", "viewer"];
  let pumping = false;
  let lastAt = 0;
  const nextJob = () => { for (const l of ORDER) if (lanes[l].length) return lanes[l].shift()!; return null; };
  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        if (!ORDER.some((l) => lanes[l].length)) return;
        const wait = lastAt + spacing - now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        const job = nextJob(); // picked AFTER the wait: a higher lane that filled meanwhile goes first
        if (!job) return;
        lastAt = now();
        await job();
      }
    } finally {
      pumping = false;
    }
  }
  function paced<T>(lane: Lane, fn: () => Promise<T>): Promise<T> {
    if (lanes[lane].length >= LANE_MAX[lane]) return Promise.reject(new PatreonBusy());
    return new Promise<T>((resolve, reject) => {
      lanes[lane].push(async () => { try { resolve(await fn()); } catch (e) { reject(e); } });
      void pump();
    });
  }

  /** One request: the deadline covers the body; a 404 is null; 429/5xx/network → unavailable. */
  async function call(what: string, url: string, init: RequestInit, lane: Lane = "background"): Promise<{ status: number; json: unknown } | null> {
    return paced(lane, async () => {
      let res: Response;
      const signal = AbortSignal.timeout(deadline);
      try {
        res = await http(url, { ...init, signal, redirect: "error" });
        const text = await readCapped(res, MAX_BYTES);
        if (res.status === 404) return null;
        if (res.status === 429 || res.status >= 500) throw new PatreonUnavailable(`${what} answered ${res.status}`);
        if (res.status >= 400) throw new PatreonRefused(what, res.status, false, oauthCode(text));
        try { return { status: res.status, json: text ? JSON.parse(text) : {} }; }
        catch { throw new PatreonUnavailable(`${what}: not JSON`); }
      } catch (e) {
        if (e instanceof PatreonUnavailable || e instanceof PatreonRefused) throw e;
        throw new PatreonUnavailable(`${what}: ${e instanceof Error && e.name === "TimeoutError" ? "no answer in time" : "could not be reached"}`);
      }
    });
  }

  function tokenForm(fields: Record<string, string>): RequestInit {
    return { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(fields).toString() };
  }
  function clientPair(): { id: string; secret: string } {
    const id = deps.clientId();
    const secret = deps.clientSecret();
    if (!id || !secret) throw new PatreonRefused("client not set up", 0);
    return { id, secret };
  }

  /** "Link Patreon"'s code → the patron's access token (kept by the caller for this request only). */
  async function exchangeCode(code: string, redirectUri: string): Promise<string> {
    const c = clientPair();
    const r = await call("token exchange", TOKEN_URL, tokenForm({ grant_type: "authorization_code", code, client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri }), "viewer");
    const tok = str((r?.json as { access_token?: unknown } | undefined)?.access_token);
    if (!tok) throw new PatreonRefused("token exchange", r ? r.status : 404);
    return tok;
  }

  /** Who the patron is, by their own token: their Patreon user id and their membership(s) of the
   *  client owner's campaign (all `identity` alone can see). */
  async function identity(patronToken: string): Promise<{ userId: string; memberIds: string[] }> {
    const r = await call("identity", `${API}/identity?include=memberships&fields%5Bmember%5D=patron_status`, {
      headers: { Authorization: `Bearer ${patronToken}`, Accept: "application/json" } }, "viewer");
    const data = (r?.json as { data?: JsonApiResource } | undefined)?.data;
    const userId = data && typeof data.id === "string" && /^[0-9]{1,20}$/.test(data.id) ? data.id : null;
    if (!data || data.type !== "user" || !userId) throw new PatreonRefused("identity", r ? r.status : 404);
    return { userId, memberIds: refIds(data, "memberships") };
  }

  // ── The creator's token ───────────────────────────────────────────────────────────────────────
  let cached: { token: string; until: number; seed: string } | null = null;
  const seedHash = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

  /** A live creator access token. ONE renewal at a time per process (single-flight), and across
   *  processes a short lease on the row (`renewing_until`): Patreon honours a refresh token once, so
   *  two renewals racing would spend it twice. The renewal's Patreon call holds NO transaction and no
   *  row lock — the row is read, leased and written in three short statements around it — and goes
   *  first in the queue (the "token" lane). `rejected`: the token a read just got a 401 for. */
  async function creatorToken(rejected?: string): Promise<string> {
    const seed = deps.seedRefreshToken();
    if (!seed) throw new PatreonRefused("creator token not set up", 0, true);
    const hash = seedHash(seed);
    if (!rejected && cached && cached.seed === hash && cached.until > now()) return cached.token;
    if (!renewing) renewing = renewOrRead(hash, seed, rejected).catch((e) => { throw siteWide(e); }).finally(() => { renewing = null; });
    return renewing;
  }
  let renewing: Promise<string> | null = null;

  type TokenRow = { access_token: string | null; refresh_token: string | null; expires_at: Date | null; seed_hash: string | null };
  const readRow = async (): Promise<TokenRow | undefined> => {
    const c = await deps.pool.connect();
    try {
      await c.query(`INSERT INTO site.provider_tokens (provider) VALUES ('patreon') ON CONFLICT DO NOTHING`);
      return (await c.query<TokenRow>(`SELECT access_token, refresh_token, expires_at, seed_hash FROM site.provider_tokens WHERE provider = 'patreon'`)).rows[0];
    } finally { c.release(); }
  };
  /** The stored token when it is this seed's, not about to end, and not the one just refused. */
  const usable = (row: TokenRow | undefined, hash: string, rejected?: string): { token: string; until: number } | null => {
    if (row?.seed_hash !== hash) return null;
    const token = decToken(row.access_token);
    const until = row.expires_at ? new Date(row.expires_at).getTime() - RENEW_EARLY_MS : 0;
    return token && until > now() && token !== rejected ? { token, until } : null;
  };

  async function renewOrRead(hash: string, seed: string, rejected?: string): Promise<string> {
    const row = await readRow();
    const have = usable(row, hash, rejected);
    if (have) { cached = { ...have, seed: hash }; return have.token; }
    // The lease: one renewal across processes. Another process holding it is waited for briefly.
    const lease = await deps.pool.query(
      `UPDATE site.provider_tokens SET renewing_until = now() + interval '30 seconds'
        WHERE provider = 'patreon' AND (renewing_until IS NULL OR renewing_until < now()) RETURNING 1`);
    if (!lease.rowCount) {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const theirs = usable(await readRow(), hash, rejected);
        if (theirs) { cached = { ...theirs, seed: hash }; return theirs.token; }
      }
      throw new PatreonUnavailable("creator token: another renewal did not finish");
    }
    try {
      // Read AGAIN under the lease: another process may have renewed between this caller's first
      // read and its lease (it read "nothing usable", the other finished and freed the lease, and
      // this one then took it). Renewing from the first read would send a refresh token Patreon has
      // already honoured once — it is refused, and every read with it until the owner pastes a new
      // one. (Seen as one renewal too many in CI run 44218768432, 2026-11-17.)
      const held = await readRow();
      const theirs = usable(held, hash, rejected);
      if (theirs) {
        await deps.pool.query(`UPDATE site.provider_tokens SET renewing_until = NULL WHERE provider = 'patreon'`);
        cached = { ...theirs, seed: hash };
        return theirs.token;
      }
      const refresh = (held?.seed_hash === hash ? decToken(held.refresh_token) : null) ?? seed;
      const c = clientPair();
      // The renewal's result on `token/patreon` (deliveries.ts). The install's own token: nobody is
      // told when Patreon refuses it, so every failure is unexplained (three days unread, 2026-11).
      const record = deliveryRecorder((sql, p) => deps.pool.query(sql, p));
      const r = await call("creator token renewal", TOKEN_URL, tokenForm({ grant_type: "refresh_token", refresh_token: refresh, client_id: c.id, client_secret: c.secret }), "token")
        .catch((e: unknown) => { void record("token/patreon", "unexplained", { code: e instanceof PatreonRefused ? `refused_${e.status}${e.code ? `_${e.code}` : ""}` : "no_answer" }); throw e; });
      const body = (r?.json ?? {}) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown };
      const access = str(body.access_token);
      void record("token/patreon", access ? "ok" : "unexplained", access ? {} : { code: `no_token_${r ? r.status : 404}` });
      if (!access) throw new PatreonRefused("creator token renewal", r ? r.status : 404, true);
      const next = str(body.refresh_token) ?? refresh;
      const lifeMs = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in * 1000 : 3_600_000;
      const expires = new Date(now() + lifeMs);
      await deps.pool.query(
        `UPDATE site.provider_tokens SET access_token = $1, refresh_token = $2, expires_at = $3, seed_hash = $4,
                refreshed_at = now(), updated_at = now(), renewing_until = NULL
          WHERE provider = 'patreon'`, [encToken(access), encToken(next), expires, hash]);
      cached = { token: access, until: expires.getTime() - RENEW_EARLY_MS, seed: hash };
      log.log("[patreon] renewed the creator token");
      return access;
    } catch (e) {
      await deps.pool.query(`UPDATE site.provider_tokens SET renewing_until = NULL WHERE provider = 'patreon'`).catch(() => {});
      throw e;
    }
  }

  /** @test-only a case that is not about the token starts with one already known. */
  function primeCreatorToken(token: string): void {
    const seed = deps.seedRefreshToken();
    if (seed) cached = { token, until: now() + 3_600_000, seed: seedHash(seed) };
  }

  /** A creator-token GET; a 401 renews the token once and asks again. */
  async function creatorGet(what: string, url: string, lane: Lane = "background"): Promise<unknown | null> {
    const ask = async (token: string) => call(what, url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, lane);
    const first = await creatorToken();
    try {
      return (await ask(first))?.json ?? null;
    } catch (e) {
      if (!(e instanceof PatreonRefused) || e.status !== 401) throw e;
      // A 401 again with a token just renewed: the token is refused, not this one read.
      try { return (await ask(await creatorToken(first)))?.json ?? null; } catch (again) {
        throw again instanceof PatreonRefused && again.status === 401 ? siteWide(again) : again;
      }
    }
  }

  /** The creator's campaign and its tiers. The creator token reaches exactly one campaign; any other
   *  number is refused (the site would not know which members are its own). */
  async function campaign(): Promise<{ campaignId: string; tiers: PatreonTier[] }> {
    let json: { data?: JsonApiResource[]; included?: JsonApiResource[] } | null;
    try {
      json = await creatorGet("campaign", `${API}/campaigns?include=tiers&fields%5Btier%5D=title,amount_cents,published`) as typeof json;
    } catch (e) { throw siteWide(e); }
    const list = Array.isArray(json?.data) ? json!.data : [];
    if (list.length !== 1 || typeof list[0]!.id !== "string" || !ID.test(list[0]!.id)) throw new PatreonRefused(`campaign (the creator token reaches ${list.length})`, 0, true);
    const own = new Set(refIds(list[0]!, "tiers"));
    const tiers = (json?.included ?? []).filter((t) => t?.type === "tier" && typeof t.id === "string" && own.has(t.id)).map((t) => ({
      id: t.id as string,
      title: str(t.attributes?.title)?.slice(0, 120) ?? "",
      amountCents: typeof t.attributes?.amount_cents === "number" ? t.attributes.amount_cents : null,
      published: t.attributes?.published === true,
    }));
    return { campaignId: list[0]!.id as string, tiers };
  }

  let campaignCache: { id: string; until: number } | null = null;
  /** The campaign id, remembered for ten minutes. */
  async function campaignId(): Promise<string> {
    if (campaignCache && campaignCache.until > now()) return campaignCache.id;
    const { campaignId: id } = await campaign();
    campaignCache = { id, until: now() + 10 * 60 * 1000 };
    return id;
  }

  /** One member, read with the creator's token. null = Patreon has no such member. */
  async function getMember(memberId: string, lane: Lane = "background"): Promise<PatreonMember | null> {
    if (!ID.test(memberId)) return null;
    const json = await creatorGet("member", `${API}/members/${encodeURIComponent(memberId)}?${MEMBER_QUERY}`, lane) as { data?: JsonApiResource } | null;
    return json ? parseMember(json.data) : null;
  }

  /** One page of the campaign's members (up to 1,000), and the cursor of the next page. */
  async function listMembers(cursor: string | null, lane: Lane = "background"): Promise<{ members: PatreonMember[]; next: string | null }> {
    const id = await campaignId();
    const page = cursor ? `&page%5Bcursor%5D=${encodeURIComponent(cursor)}` : "";
    const json = await creatorGet("members", `${API}/campaigns/${encodeURIComponent(id)}/members?${MEMBER_QUERY}&page%5Bcount%5D=1000${page}`, lane) as
      { data?: JsonApiResource[]; meta?: { pagination?: { cursors?: { next?: unknown } } } } | null;
    const members = (Array.isArray(json?.data) ? json!.data : []).map(parseMember).filter((m): m is PatreonMember => m !== null);
    const next = str(json?.meta?.pagination?.cursors?.next);
    return { members, next: next && next.length <= 512 ? next : null };
  }

  const queueLength = () => ORDER.reduce((n, l) => n + lanes[l].length, 0);
  return { exchangeCode, identity, campaign, campaignId, getMember, listMembers, creatorToken, primeCreatorToken, queueLength };
}

export type PatreonApi = ReturnType<typeof createPatreonApi>;

let bound: PatreonApi | null = null;
/** The site's one Patreon client, on the settings and the site's pool (made on first use; dynamic
 *  so plain `node --test` can load this file without the pool). */
export async function patreonApi(): Promise<PatreonApi> {
  if (!bound) {
    const { default: pool } = await import("../../lib/db.ts");
    bound = createPatreonApi({
      pool,
      clientId: () => instanceString("patreon.clientId"),
      clientSecret: () => instanceString("patreon.clientSecret"),
      seedRefreshToken: () => instanceString("patreon.creatorRefreshToken"),
    });
  }
  return bound;
}
