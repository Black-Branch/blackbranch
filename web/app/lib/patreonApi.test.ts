// Patreon's API client (task 71): what it sends, what it keeps, and its limits — against a scripted
// Patreon (nothing is sent to Patreon). The creator-token store runs on the REAL schema
// (site.provider_tokens, v192) when SQL_PARSE_DATABASE_URL points at a local throwaway.
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createPatreonApi, parseMember, patreonAuthorizeUrl, PatreonRefused, PatreonUnavailable, type PatreonHttp } from "./patreonApi.ts";

process.env.TOKEN_ENC_KEY ??= "ab".repeat(32);

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skipDb = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

type Sent = { url: string; method: string; auth: string | null; body: string };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A scripted Patreon: each request answered by `answer`, every request recorded. */
function scripted(answer: (s: Sent) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const http: PatreonHttp = async (url, init) => {
    const s = { url, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), body: typeof init.body === "string" ? init.body : "" };
    sent.push(s);
    return answer(s);
  };
  return { http, sent };
}
const noPool = { connect: async () => { throw new Error("no database in this case"); }, query: async () => { throw new Error("no database in this case"); } } as never;
const settings = { clientId: () => "client-1", clientSecret: () => "secret-1", seedRefreshToken: () => "seed-refresh" };

test("the authorize URL asks for `identity` alone and carries the state", () => {
  const u = new URL(patreonAuthorizeUrl("client-1", "https://site.test/api/billing/patreon/callback", "st4te"));
  assert.equal(u.origin + u.pathname, "https://www.patreon.com/oauth2/authorize");
  assert.equal(u.searchParams.get("scope"), "identity");
  assert.equal(u.searchParams.get("state"), "st4te");
  assert.equal(u.searchParams.get("response_type"), "code");
});

test("a member keeps only the fields the site acts on — no name, no email, no note", () => {
  const m = parseMember({
    id: "0b1c2d3e-0000-4000-8000-000000000001", type: "member",
    attributes: { full_name: "Casey Q. Legalname", email: "casey@site.test", note: "hi", patron_status: "active_patron", last_charge_status: "Paid",
      last_charge_date: "2026-11-01T00:00:00Z", next_charge_date: "2026-12-01T00:00:00Z", pledge_cadence: 1, is_free_trial: false, is_gifted: false },
    relationships: { user: { data: { id: "4242", type: "user" } }, campaign: { data: { id: "77", type: "campaign" } },
      currently_entitled_tiers: { data: [{ id: "1001", type: "tier" }, { id: "bad id!", type: "tier" }] } },
  });
  assert.deepEqual(m, { memberId: "0b1c2d3e-0000-4000-8000-000000000001", userId: "4242", campaignId: "77", patronStatus: "active_patron",
    lastChargeStatus: "Paid", lastChargeDate: "2026-11-01T00:00:00Z", nextChargeDate: "2026-12-01T00:00:00Z", pledgeCadence: 1,
    isFreeTrial: false, isGifted: false, tierIds: ["1001"] });
  assert.ok(!JSON.stringify(m).includes("Legalname") && !JSON.stringify(m).includes("@site.test"));
  assert.equal(parseMember({ id: "x", type: "user" }), null);
});

test("the patron's identity: the user id and this campaign's memberships, by the patron's own token", async () => {
  const { http, sent } = scripted(() => json(200, { data: { id: "4242", type: "user", relationships: { memberships: { data: [{ id: "m-1", type: "member" }] } } } }));
  const api = createPatreonApi({ http, pool: noPool, ...settings, spacingMs: 0 });
  assert.deepEqual(await api.identity("patron-token"), { userId: "4242", memberIds: ["m-1"] });
  assert.equal(sent[0]!.auth, "Bearer patron-token");
  assert.match(sent[0]!.url, /^https:\/\/www\.patreon\.com\/api\/oauth2\/v2\/identity\?include=memberships/);
});

test("the code exchange posts the client's pair as a form, and a refusal is never Patreon's words", async () => {
  const { http, sent } = scripted(() => json(400, { error: "invalid_grant", error_description: "<Patreon's own words>" }));
  const api = createPatreonApi({ http, pool: noPool, ...settings, spacingMs: 0 });
  await assert.rejects(api.exchangeCode("c0de", "https://site.test/cb"), (e: unknown) => e instanceof PatreonRefused && !e.message.includes("Patreon's own words"));
  const form = new URLSearchParams(sent[0]!.body);
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("client_secret"), "secret-1");
  assert.equal(form.get("redirect_uri"), "https://site.test/cb");
});

test("limits: an oversized reply, a 429, a 5xx and a stall are 'unavailable', never a hang or a partial read", async () => {
  // Valid JSON, no length declared: the cap is counted while the body is read.
  const huge = JSON.stringify({ data: { id: "1", type: "user", attributes: { pad: "x".repeat(5 * 1024 * 1024) } } });
  const big = scripted(() => new Response(new Blob([huge]).stream(), { status: 200 }));
  await assert.rejects(createPatreonApi({ http: big.http, pool: noPool, ...settings, spacingMs: 0 }).identity("t"), /reply too large/);
  const declared = scripted(() => new Response("{}", { status: 200, headers: { "content-length": String(5 * 1024 * 1024) } }));
  await assert.rejects(createPatreonApi({ http: declared.http, pool: noPool, ...settings, spacingMs: 0 }).identity("t"), /reply too large/);
  const limited = scripted(() => json(429, { retry_after_seconds: 30 }));
  await assert.rejects(createPatreonApi({ http: limited.http, pool: noPool, ...settings, spacingMs: 0 }).identity("t"), PatreonUnavailable);
  const down = scripted(() => json(503, {}));
  await assert.rejects(createPatreonApi({ http: down.http, pool: noPool, ...settings, spacingMs: 0 }).identity("t"), PatreonUnavailable);
  const stall: PatreonHttp = (_u, init) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" }))));
  const t0 = Date.now();
  await assert.rejects(createPatreonApi({ http: stall, pool: noPool, ...settings, spacingMs: 0, deadlineMs: 200 }).identity("t"), PatreonUnavailable);
  assert.ok(Date.now() - t0 < 2_000, "the deadline holds");
});

test("calls are paced one at a time, at least the spacing apart", async () => {
  const at: number[] = [];
  const http: PatreonHttp = async () => { at.push(Date.now()); return json(200, { data: { id: "1", type: "user" } }); };
  const api = createPatreonApi({ http, pool: noPool, ...settings, spacingMs: 120 });
  await Promise.all([api.identity("a"), api.identity("b"), api.identity("c")]);
  assert.equal(at.length, 3);
  assert.ok(at[1]! - at[0]! >= 110 && at[2]! - at[1]! >= 110, `spacing ${at[1]! - at[0]!}, ${at[2]! - at[1]!}`);
});

test("F2, the 20-account sequence: link callbacks pile up — the queue stays bounded, the rest are told 'busy' at once, and the drain's reads go first", async () => {
  const order: string[] = [];
  const http: PatreonHttp = async (url) => {
    order.push(url.includes("/identity") ? "viewer" : "background");
    return json(200, url.includes("/identity")
      ? { data: { id: "1", type: "user" } }
      : { data: { id: "m-1", type: "member", attributes: {}, relationships: { campaign: { data: { id: "77", type: "campaign" } } } } });
  };
  const api = createPatreonApi({ http, pool: noPool, ...settings, spacingMs: 20, log: { log: () => {}, warn: () => {} } });
  // The creator token is already known (no renewal in this case).
  api.primeCreatorToken("creator-access");
  // 20 accounts × 5 callbacks = 100 viewer calls (each callback's identity read), all at once.
  const viewer = Array.from({ length: 100 }, (_, i) => api.identity(`t${i}`).then(() => "ok", (e: unknown) => (e instanceof PatreonUnavailable ? "busy" : "other")));
  // …and the drain's member read arrives AFTER them.
  const drainRead = api.getMember("m-1").then(() => order.indexOf("background"));
  const results = await Promise.all(viewer);
  const busy = results.filter((r) => r === "busy").length;
  assert.ok(busy >= 90, `the queue was not bounded: ${busy} of 100 refused`);
  assert.equal(results.filter((r) => r === "other").length, 0);
  assert.ok((await drainRead) <= 2, `the drain waited behind ${await drainRead} link reads`);
  assert.ok(api.queueLength() === 0);
});

test("F2: the creator token is renewed once per process, and its Patreon call is made with NO transaction or row lock held", { skip: skipDb }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
  try {
    let renewals = 0;
    let lockFree: boolean | null = null;
    const http: PatreonHttp = async (url) => {
      if (url.endsWith("/token")) {
        renewals++;
        // While Patreon is being asked, another connection can lock the row at once.
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          lockFree = await c.query(`SELECT 1 FROM site.provider_tokens WHERE provider = 'patreon' FOR UPDATE NOWAIT`).then(() => true, () => false);
          await c.query("ROLLBACK");
        } finally { c.release(); }
        return json(200, { access_token: `access-${renewals}`, refresh_token: `refresh-${renewals}`, expires_in: 3600 });
      }
      return json(200, {});
    };
    const api = createPatreonApi({ http, pool, ...settings, spacingMs: 0, log: { log: () => {}, warn: () => {} } });
    const got = await Promise.all(Array.from({ length: 10 }, () => api.creatorToken()));
    assert.deepEqual([...new Set(got)], ["access-1"]);
    assert.equal(renewals, 1, "ten callers renewed more than once");
    assert.equal(lockFree, true, "the renewal held a row lock across Patreon's answer");
  } finally {
    await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
    await pool.end();
  }
});

test("the creator token, on a real database: renewed from the setting once, kept encrypted, renewed again only when due; a new setting starts over", { skip: skipDb }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
  try {
    let clock = Date.parse("2026-11-15T00:00:00Z");
    let n = 0;
    const { http, sent } = scripted((s) => {
      if (s.url.endsWith("/api/oauth2/token")) {
        n++;
        return json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 });
      }
      return json(200, { data: [{ id: "77", type: "campaign", relationships: { tiers: { data: [{ id: "1001", type: "tier" }] } } }],
        included: [{ id: "1001", type: "tier", attributes: { title: "Fan", amount_cents: 500, published: true } }, { id: "5", type: "tier", attributes: { title: "not ours" } }] });
    });
    let seed = "seed-refresh";
    const make = () => createPatreonApi({ http, pool, clientId: settings.clientId, clientSecret: settings.clientSecret, seedRefreshToken: () => seed, now: () => clock, spacingMs: 0, log: { log: () => {}, warn: () => {} } });
    const api = make();
    // Two callers at once: ONE renewal (a refresh token is honoured once).
    const [a, b] = await Promise.all([api.creatorToken(), make().creatorToken()]);
    assert.equal(a, "access-1");
    assert.equal(b, "access-1");
    assert.equal(sent.filter((s) => s.url.endsWith("/token")).length, 1);
    assert.equal(new URLSearchParams(sent[0]!.body).get("refresh_token"), "seed-refresh");
    const row = (await pool.query(`SELECT access_token, refresh_token FROM site.provider_tokens WHERE provider = 'patreon'`)).rows[0];
    assert.ok(row.access_token.startsWith("v1:") && row.refresh_token.startsWith("v1:"), "stored encrypted");
    assert.ok(!row.refresh_token.includes("refresh-1"));
    // The campaign: its own tiers only.
    assert.deepEqual(await api.campaign(), { campaignId: "77", tiers: [{ id: "1001", title: "Fan", amountCents: 500, published: true }] });
    assert.equal(sent.find((s) => s.url.includes("/campaigns"))!.auth, "Bearer access-1");
    // RESTART: a new process uses the kept token, then renews with the KEPT refresh token when due.
    assert.equal(await make().creatorToken(), "access-1");
    clock += 3600_000;
    assert.equal(await make().creatorToken(), "access-2");
    assert.equal(new URLSearchParams(sent.filter((s) => s.url.endsWith("/token"))[1]!.body).get("refresh_token"), "refresh-1");
    // Two processes find the token due at once: ONE renewal, with the kept refresh token, and both
    // get its access token (the row's lock; Patreon honours a refresh token once).
    clock += 3600_000;
    const [c, d] = await Promise.all([make().creatorToken(), make().creatorToken()]);
    assert.equal(c, "access-3");
    assert.equal(d, "access-3");
    assert.equal(sent.filter((s) => s.url.endsWith("/token")).length, 3, "a due token was renewed twice");
    seed = "pasted-again";
    // The owner pastes a new refresh token: the row starts again from it.
    seed = "pasted-again";
    assert.equal(await make().creatorToken(), "access-4");
    assert.equal(new URLSearchParams(sent.filter((s) => s.url.endsWith("/token"))[3]!.body).get("refresh_token"), "pasted-again");
  } finally {
    await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
    await pool.end();
  }
});

test("a caller that read before another's renewal finished, and takes the lease after it, does not renew again (the stale read)", { skip: skipDb }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
  try {
    let n = 0;
    const { http, sent } = scripted((s) => {
      if (s.url.endsWith("/api/oauth2/token")) { n++; return json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 }); }
      return json(200, {});
    });
    const clock = Date.parse("2026-11-15T00:00:00Z");
    const make = (p: unknown) => createPatreonApi({ http, pool: p as never, clientId: settings.clientId, clientSecret: settings.clientSecret, seedRefreshToken: () => "seed-refresh", now: () => clock, spacingMs: 0, log: { log: () => {}, warn: () => {} } });
    // B's pool: its lease request waits until A has renewed and freed the lease — B's own read of
    // the row ("nothing usable") is already behind it by then.
    let bHasRead!: () => void; const bRead = new Promise<void>((r) => { bHasRead = r; });
    let aIsDone!: () => void; const aDone = new Promise<void>((r) => { aIsDone = r; });
    const slow = {
      connect: () => pool.connect(),
      query: async (sql: string, params?: unknown[]) => {
        if (/SET renewing_until = now\(\) \+ interval/.test(sql)) { bHasRead(); await aDone; }
        return pool.query(sql, params as never);
      },
    };
    const pB = make(slow).creatorToken();
    await bRead;
    const a = await make(pool).creatorToken();
    aIsDone();
    const b = await pB;
    assert.equal(a, "access-1");
    assert.equal(b, "access-1", "the second caller renewed from its stale read");
    assert.equal(sent.filter((s) => s.url.endsWith("/token")).length, 1, "a refresh token was sent twice");
    // And the lease it took is free again: the next due renewal is not made to wait.
    const lease = (await pool.query(`SELECT renewing_until FROM site.provider_tokens WHERE provider = 'patreon'`)).rows[0];
    assert.equal(lease.renewing_until, null);
  } finally {
    await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
    await pool.end();
  }
});

test("a creator token Patreon refuses (401) is renewed once and the read asked again", { skip: skipDb }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
  try {
    let n = 0;
    const { http, sent } = scripted((s) => {
      if (s.url.endsWith("/token")) { n++; return json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 }); }
      if (s.auth === "Bearer access-1") return json(401, {});
      return json(200, { data: { id: "m-1", type: "member", attributes: { patron_status: "active_patron" }, relationships: {} } });
    });
    const api = createPatreonApi({ http, pool, ...settings, spacingMs: 0, log: { log: () => {}, warn: () => {} } });
    const m = await api.getMember("m-1");
    assert.equal(m?.memberId, "m-1");
    assert.equal(sent.filter((s) => s.url.endsWith("/token")).length, 2);
    assert.equal(sent.at(-1)!.auth, "Bearer access-2");
  } finally {
    await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'patreon'`);
    await pool.end();
  }
});

test("a refusal carries Patreon's fixed OAuth error code (task 85) — the journal line names it, Patreon's own words never travel", async () => {
  const { http } = scripted(() => json(400, { error: "invalid_grant", error_description: "Some free words from Patreon" }));
  const api = createPatreonApi({ http, pool: noPool, ...settings, spacingMs: 0 });
  const e = await api.exchangeCode("code-1", "https://site.test/cb").then(() => null, (x: unknown) => x);
  assert.ok(e instanceof PatreonRefused);
  assert.equal((e as PatreonRefused).code, "invalid_grant");
  assert.match((e as Error).message, /refused \(400 invalid_grant\)$/);
  assert.doesNotMatch((e as Error).message, /free words/);
  const client = scripted(() => json(401, { error: "invalid_client" }));
  const e2 = await createPatreonApi({ http: client.http, pool: noPool, ...settings, spacingMs: 0 }).exchangeCode("c", "https://site.test/cb").then(() => null, (x: unknown) => x);
  assert.equal((e2 as PatreonRefused).code, "invalid_client");
  // Anything that is not one of OAuth's fixed codes is no code at all.
  for (const body of [{ error: "Your token was <b>bad</b>" }, { error: 7 }, "not json", { errors: [{ code: "invalid_grant" }] }]) {
    const odd = scripted(() => (typeof body === "string" ? new Response(body, { status: 400 }) : json(400, body)));
    const e3 = await createPatreonApi({ http: odd.http, pool: noPool, ...settings, spacingMs: 0 }).exchangeCode("c", "https://site.test/cb").then(() => null, (x: unknown) => x);
    assert.ok(e3 instanceof PatreonRefused, JSON.stringify(body));
    assert.equal((e3 as PatreonRefused).code, null, JSON.stringify(body));
    assert.match((e3 as Error).message, /refused \(400\)$/);
  }
});
