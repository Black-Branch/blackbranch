// The bot's own Twitch account (twitchBot.ts) on the REAL schema (site.provider_tokens, v216), against
// a scripted Twitch: nothing here reaches Twitch.
// Locally: SQL_PARSE_DATABASE_URL=… node --test app/lib/twitchBot.db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { createTwitchBot, TwitchBotLater } from "./twitchBot.ts";

process.env.TOKEN_ENC_KEY ??= "ab".repeat(32);
const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const BACK = "https://site.test/api/auth/link/twitch/callback";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Sent = { url: string; form: URLSearchParams; auth: string | null };

/** A fake Twitch: codes and refresh tokens are honoured once; `who` is the account that signs in. */
function world(pool: Pool) {
  const w = {
    clock: Date.parse("2026-12-21T12:00:00Z"), sent: [] as Sent[], lines: [] as string[], changed: 0, minted: [] as string[],
    who: { user_id: "900", login: "caseybot", client_id: "app-1", scopes: ["chat:read", "chat:edit"] } as Record<string, unknown>,
    settings: { "twitch.clientId": "app-1", "twitch.clientSecret": "app-secret-1", "platform.twitch.channel": "Casey", "platform.twitch.broadcasterId": "100" } as Record<string, string | null>,
    /** What a renewal answers instead of a new pair. */
    renewal: null as null | (() => Response | Promise<Response>),
    /** What validate answers instead of `who`. */
    validate: null as null | (() => Response),
    /** Runs while Twitch is being asked for a renewal. */
    during: null as null | (() => Promise<void>),
  };
  let n = 0;
  const mint = () => { n++; w.minted.push(`access-secret-${n}`, `refresh-secret-${n}`); return json(200, { access_token: `access-secret-${n}`, refresh_token: `refresh-secret-${n}`, expires_in: 14_400, scope: ["chat:read"], token_type: "bearer" }); };
  const http = async (url: string, init: RequestInit) => {
    const s = { url, form: new URLSearchParams(typeof init.body === "string" ? init.body : ""), auth: new Headers(init.headers).get("authorization") };
    w.sent.push(s);
    if (url.endsWith("/token")) {
      if (s.form.get("grant_type") === "authorization_code") return mint();
      if (w.during) { const d = w.during; w.during = null; await d(); }
      return w.renewal ? w.renewal() : mint();
    }
    if (url.endsWith("/validate")) return w.validate ? w.validate() : json(200, w.who);
    if (url.endsWith("/revoke")) return new Response("", { status: 200 });
    throw new Error(`unexpected ${url}`);
  };
  const say = (...a: unknown[]) => { w.lines.push(a.join(" ")); };
  const make = () => createTwitchBot({ pool, http, now: () => w.clock, setting: (k) => w.settings[k] ?? null, changed: async () => { w.changed++; }, log: { log: say, warn: say } });
  const renewals = () => w.sent.filter((s) => s.form.get("grant_type") === "refresh_token");
  const revoked = () => w.sent.filter((s) => s.url.endsWith("/revoke")).map((s) => s.form.get("token"));
  return { w, make, renewals, revoked };
}

function dbTest(name: string, run: (pool: Pool) => Promise<void>) {
  test(name, { skip }, async () => {
    const pool = new Pool({ connectionString: DB_URL, max: 6 });
    const clean = () => pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'twitch-bot'`);
    await clean();
    try { await run(pool); } finally { await clean(); await pool.end(); }
  });
}
const row = async (pool: Pool) => (await pool.query(`SELECT * FROM site.provider_tokens WHERE provider = 'twitch-bot'`)).rows[0];
const connect = async (bot: ReturnType<typeof createTwitchBot>) => assert.equal(await bot.finish("code-1", "verifier-1", BACK), "connected");
const tokenOf = (a: { state: string; token?: string }) => a.token;

test("Connect leads to Twitch with the install's client id, the chat permissions alone, and asks who signs in", () => {
  const { make, w } = world(null as never);
  const s = make().begin("@casey:site.test", BACK)!;
  const u = new URL(s.authorizationUrl);
  assert.equal(u.origin + u.pathname, "https://id.twitch.tv/oauth2/authorize");
  assert.equal(u.searchParams.get("client_id"), "app-1");
  assert.equal(u.searchParams.get("redirect_uri"), BACK);
  assert.equal(u.searchParams.get("scope"), "chat:read chat:edit");
  assert.equal(u.searchParams.get("force_verify"), "true");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("state"), s.flow.state);
  assert.ok(!s.authorizationUrl.includes(s.flow.codeVerifier) && !s.authorizationUrl.includes("app-secret-1"));
  w.settings["twitch.clientSecret"] = null;
  assert.equal(make().begin("@casey:site.test", BACK), null, "no app saved: nothing to connect with");
});

dbTest("connect keeps the pair sealed with Twitch's name for the account, and tells the reader", async (pool) => {
  const { w, make } = world(pool);
  const bot = make();
  assert.deepEqual(await bot.status(), { app: true, state: "none", name: null });
  assert.deepEqual(await bot.token(), { state: "none" });
  await connect(bot);
  const r = await row(pool);
  assert.ok(r.access_token.startsWith("v1:") && r.refresh_token.startsWith("v1:"), "stored encrypted");
  assert.ok(!JSON.stringify(r).includes("secret-1"));
  assert.equal(w.sent[0]!.form.get("code_verifier"), "verifier-1");
  assert.equal(w.changed, 1);
  assert.deepEqual(await bot.status(), { app: true, state: "connected", name: "caseybot" });
  const t = await bot.token();
  assert.ok(t.state === "connected" && t.token === "access-secret-1" && t.login === "caseybot" && t.connectedAt);
  assert.ok(!JSON.stringify(t).includes("refresh-secret"), "the refresh token never leaves the site");
  for (const m of w.minted) assert.ok(!w.lines.join("\n").includes(m) && !w.sent.some((s) => s.url.includes(m)), "a token in a log line or a URL");
});

dbTest("the channel's own account, a missing permission, another app's token: refused, revoked, nothing stored", async (pool) => {
  const cases: [Record<string, unknown>, string][] = [
    [{ user_id: "100", login: "renamed" }, "channel"], [{ login: "casey" }, "channel"],
    [{ scopes: ["chat:read"] }, "permission"], [{ client_id: "someone-else" }, "failed"],
  ];
  for (const [who, result] of cases) {
    const { w, make, revoked } = world(pool);
    Object.assign(w.who, who);
    assert.equal(await make().finish("c", "v", BACK), result);
    assert.deepEqual(revoked(), ["access-secret-1"]);
    assert.equal(await row(pool), undefined);
    assert.equal(w.changed, 0);
  }
});

dbTest("a token about to end is renewed ONCE for two callers, in one process and across two", async (pool) => {
  const { w, make, renewals } = world(pool);
  const bot = make();
  await connect(bot);
  w.clock += 14_400_000 - 9 * 60_000;
  let lockFree: boolean | null = null;
  w.during = async () => { lockFree = await pool.query(`SELECT 1 FROM site.provider_tokens WHERE provider = 'twitch-bot' FOR UPDATE NOWAIT`).then(() => true, () => false); };
  const got = await Promise.all([bot.token(), bot.token(), make().token(), make().token()]);
  assert.deepEqual([...new Set(got.map(tokenOf))], ["access-secret-2"]);
  assert.equal(renewals().length, 1, "a refresh token is honoured once");
  assert.equal(renewals()[0]!.form.get("refresh_token"), "refresh-secret-1");
  assert.equal(lockFree, true, "the row was locked while Twitch was asked");
  // The rotated one is what the next renewal sends.
  w.clock += 14_400_000;
  assert.equal(tokenOf(await make().token()), "access-secret-3");
  assert.equal(renewals()[1]!.form.get("refresh_token"), "refresh-secret-2");
});

dbTest("a token Twitch rejected is renewed; the renewed one rejected at once is refused only when Twitch's validate says so, and nothing loops", async (pool) => {
  const { w, make, renewals } = world(pool);
  const bot = make();
  await connect(bot);
  assert.equal(tokenOf(await bot.token(sha("access-secret-1"))), "access-secret-2");
  assert.equal(tokenOf(await bot.token(sha("access-secret-1"))), "access-secret-2", "the old one named again: the new one is the answer");
  assert.equal(renewals().length, 1);
  w.clock += 30_000;
  // A short fault at Twitch: the token is good, or nobody can say. The account stays, nothing is renewed.
  for (const v of [null, () => json(503, {}), () => { throw new Error("ECONNRESET"); }]) {
    w.validate = v;
    assert.equal(tokenOf(await bot.token(sha("access-secret-2"))), "access-secret-2");
    assert.equal((await row(pool)).renewing_until, null, "the lease is freed");
  }
  assert.equal((await bot.status()).state, "connected");
  assert.equal(renewals().length, 1);
  w.validate = () => json(401, { message: "invalid access token" });
  assert.equal((await bot.token(sha("access-secret-2"))).state, "refused");
  assert.equal((await bot.token(sha("access-secret-2"))).state, "refused");
  assert.equal(renewals().length, 1);
});

dbTest("a refused renewal: reconnect, and Twitch is not asked again until it is", async (pool) => {
  for (const [status, message] of [[400, "Invalid refresh token"], [401, "anything"]] as const) {
    const { w, make, renewals } = world(pool);
    const bot = make();
    await connect(bot);
    w.clock += 14_400_000;
    w.renewal = () => json(status, { status, message });
    assert.equal((await bot.token()).state, "refused");
    assert.equal((await bot.token(sha("access-secret-1"))).state, "refused");
    assert.equal((await make().token()).state, "refused");
    assert.equal(renewals().length, 1);
    assert.deepEqual(await bot.status(), { app: true, state: "refused", name: "caseybot" });
    w.renewal = null;
    await connect(bot);
    assert.equal((await bot.token()).state, "connected");
  }
});

dbTest("a wrong app secret, a 429, a 5xx or no answer is 'try later', never a refusal; a token with minutes left still serves", async (pool) => {
  const { w, make, renewals } = world(pool);
  const bot = make();
  await connect(bot);
  w.clock += 14_400_000 - 5 * 60_000;
  w.renewal = () => json(503, {});
  assert.equal(tokenOf(await bot.token()), "access-secret-1", "it is good for five more minutes");
  await assert.rejects(bot.token(sha("access-secret-1")), TwitchBotLater, "not when Twitch rejected it");
  w.clock += 6 * 60_000;
  for (const answer of [() => json(403, { message: "invalid client secret" }), () => json(400, { message: "invalid client" }), () => json(429, {}), () => { throw new Error("ECONNRESET"); }]) {
    w.renewal = answer;
    await assert.rejects(bot.token(), TwitchBotLater);
  }
  assert.equal((await bot.status()).state, "connected");
  w.renewal = null;
  const before = renewals().length;
  assert.equal(tokenOf(await bot.token()), "access-secret-2", "the lease was freed: the next ask renews");
  assert.equal(renewals().length, before + 1);
});

dbTest("a renewal that finishes late neither revives a disconnected account nor overwrites a new one", async (pool) => {
  const { w, make, revoked } = world(pool);
  const bot = make();
  await connect(bot);
  w.clock += 14_400_000;
  w.during = async () => { await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'twitch-bot'`); };
  assert.deepEqual(await bot.token(), { state: "none" });
  assert.equal(await row(pool), undefined, "the account came back");
  assert.deepEqual(revoked(), ["access-secret-2"], "the token nobody holds is taken back");

  await connect(bot);
  w.clock += 14_400_000;
  w.during = async () => { w.who = { ...w.who, user_id: "901", login: "otherbot" }; await connect(make()); };
  const t = await bot.token();
  assert.ok(t.state === "connected" && t.login === "otherbot" && t.token === "access-secret-4", JSON.stringify(t.state));
  // A refusal of the old pair must not mark the new connection either.
  w.clock += 14_400_000;
  w.renewal = () => json(400, { message: "Invalid refresh token" });
  w.during = async () => { await connect(make()); };
  assert.equal((await bot.token()).state, "connected");
});

dbTest("connecting another account revokes the old one's token; the same account again does not", async (pool) => {
  const { w, make, revoked } = world(pool);
  await connect(make());
  await connect(make());
  assert.deepEqual(revoked(), []);
  w.who = { ...w.who, user_id: "901", login: "otherbot" };
  await connect(make());
  assert.deepEqual(revoked(), ["access-secret-2"]);
});

dbTest("disconnect forgets the pair, revokes a live token and tells the reader; Twitch down does not keep it", async (pool) => {
  const { w, make, revoked } = world(pool);
  const bot = make();
  await connect(bot);
  w.clock += 14_400_000; // run out: Twitch revokes live tokens only
  await bot.disconnect();
  assert.equal(await row(pool), undefined);
  assert.deepEqual(revoked(), ["access-secret-2"]);
  assert.equal(w.changed, 2);
  await bot.disconnect();
  assert.equal(revoked().length, 1, "nothing connected: nothing to revoke");
  await connect(bot);
  w.clock += 14_400_000;
  w.renewal = () => { throw new Error("down"); };
  await bot.disconnect();
  assert.deepEqual(await bot.token(), { state: "none" });
});

dbTest("a renewal is recorded on token/twitch-bot, one refused renewal alarms it at once, and a reconnect or a disconnect ends the alarm", async (pool) => {
  const { w, make } = world(pool);
  type Path = { alarmed_since: Date | null; last_code: string | null; ok: number };
  const path = async () => (await pool.query<Path>(`SELECT p.alarmed_since, p.last_code, (SELECT coalesce(sum(ok), 0)::int FROM stream.delivery_counts c WHERE c.path = p.path) AS ok
      FROM stream.delivery_paths p WHERE p.path = 'token/twitch-bot'`)).rows[0];
  // The record is written beside the answer, not before it.
  const until = async (want: (p: Path) => boolean) => { for (let i = 0; i < 40; i++) { const p = await path(); if (p && want(p)) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };
  const bot = make();
  await connect(bot);
  const start = (await path())!.ok;
  await bot.token(sha("access-secret-1"));
  assert.ok(await until((p) => p.ok === start + 1 && p.alarmed_since === null), "a good renewal: no alarm");
  w.clock += 14_400_000;
  w.renewal = () => json(400, { status: 400, message: "Invalid refresh token" });
  assert.equal((await bot.token()).state, "refused");
  assert.ok(await until((p) => p.alarmed_since !== null && p.last_code === "refused_400"), "nobody was told");
  await connect(bot);
  assert.equal((await path())!.alarmed_since, null, "reconnected: still red");
  w.clock += 14_400_000;
  await bot.token();
  assert.ok(await until((p) => p.alarmed_since !== null));
  await bot.disconnect();
  assert.equal((await path())!.alarmed_since, null, "disconnected: still red");
});
