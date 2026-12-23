// The bot's Twitch account through its real routes: Connect (/api/admin/twitch-bot), Twitch's return
// (/api/auth/link/twitch/callback), the chat reader's ask (/api/internal/twitch-bot) and Disconnect, on
// the real schema with a fake Twitch and a fake stream-api behind fetch.
// Locally: SQL_PARSE_DATABASE_URL=… node --test app/api/admin/twitch-bot/connect.db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import "../../../lib/testInstallValues.ts";
import { stubModules } from "../../../lib/testStubs.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
if (!unsafe) process.env.DATABASE_URL = DB_URL;
Object.assign(process.env, {
  AUTH_SECRET: "made-up-session-secret", TOKEN_ENC_KEY: "cd".repeat(32), STREAM_API_SECRET: "made-up-internal", STREAM_API_URL: "http://stream-api.test",
  TWITCH_OAUTH_CLIENT_ID: "app-1", TWITCH_OAUTH_CLIENT_SECRET: "app-secret-1", TWITCH_CHANNEL: "casey", TWITCH_BROADCASTER_ID: "100",
});

const RUN = `tb${process.pid}x${Date.now().toString(36)}`;
const ADMIN = `@${RUN}a:site.test`, ADMIN2 = `@${RUN}b:site.test`, VIEWER = `@${RUN}v:site.test`;
const S = { me: null as string | null, jar: new Map<string, string>() };
(globalThis as unknown as { __tb: typeof S }).__tb = S;
stubModules({
  "@/auth": `export const auth = async () => { const me = globalThis.__tb.me; return me ? { user: { id: me } } : null; };`,
  "next/headers": `export const cookies = async () => { const j = globalThis.__tb.jar; return {
    get: (n) => (j.has(n) ? { value: j.get(n) } : undefined), set: (n, v) => { if (v) j.set(n, v); else j.delete(n); } }; };
    export const headers = async () => new Headers();`,
});

const BOT_COOKIE = "__Host-bb_twitch_bot_state", LINK_COOKIE = "__Host-mx_link_state";
const SECRETS = ["access-secret", "refresh-secret", "app-secret-1", "made-up-internal"];

test("the bot's account: connected, handed to the reader, refused to everybody else, disconnected", { skip }, async (t) => {
  const { default: pool } = await import("../../../../lib/db.ts");
  const { NextRequest } = await import("next/server");
  const admin = await import("./route.ts");
  const callback = await import("../../auth/link/[platform]/callback/route.ts");
  const internal = await import("../../internal/twitch-bot/route.ts");
  const { sealState } = await import("../../../lib/signedStateCookie.ts");
  const { LINK_STATE_PURPOSE } = await import("../../../lib/linkState.ts");

  const twitch: { url: string; body: string }[] = [];
  const reloads: string[] = [];
  const lines: string[] = [];
  let n = 0;
  const realFetch = globalThis.fetch;
  const real = { log: console.log, warn: console.warn, error: console.error };
  for (const k of ["log", "warn", "error"] as const) console[k] = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const u = String(url), body = String(init?.body ?? "");
    if (u === "http://stream-api.test/config/reload") { reloads.push(body); return Response.json({ ok: true }); }
    twitch.push({ url: u, body });
    if (u === "https://id.twitch.tv/oauth2/token") {
      if (new URLSearchParams(body).get("code") === "bad") return Response.json({ message: "Invalid authorization code" }, { status: 400 });
      n++;
      return Response.json({ access_token: `access-secret-${n}`, refresh_token: `refresh-secret-${n}`, expires_in: 14_400 });
    }
    if (u === "https://id.twitch.tv/oauth2/validate") return Response.json({ client_id: "app-1", login: "caseybot", user_id: "900", scopes: ["chat:read", "chat:edit"], expires_in: 14_400 });
    if (u === "https://id.twitch.tv/oauth2/revoke") return new Response("");
    throw new Error("unexpected request");
  }) as typeof fetch;
  const clean = async () => {
    await pool.query(`DELETE FROM site.provider_tokens WHERE provider = 'twitch-bot'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [[ADMIN, ADMIN2, VIEWER]]);
  };
  await clean();
  t.after(async () => { globalThis.fetch = realFetch; Object.assign(console, real); await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id, is_admin) VALUES ($1, true), ($2, true), ($3, false)`, [ADMIN, ADMIN2, VIEWER]);

  const own = (method: string) => new Request("https://site.test/api/admin/twitch-bot", { method, headers: { "sec-fetch-site": "same-origin" } });
  const start = async () => {
    const res = await admin.POST(own("POST"));
    assert.equal(res.status, 200);
    return new URL(((await res.json()) as { authorizationUrl: string }).authorizationUrl).searchParams.get("state")!;
  };
  const back = async (q: Record<string, string>) => {
    const res = await callback.GET(new NextRequest(`https://site.test/api/auth/link/twitch/callback?${new URLSearchParams(q)}`), { params: Promise.resolve({ platform: "twitch" }) });
    const to = new URL(res.headers.get("location")!);
    return to.pathname + to.search;
  };
  const ask = (auth?: string, body: unknown = {}) => internal.POST(new Request("http://web:3000/api/internal/twitch-bot", { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }));
  const stored = async () => (await pool.query(`SELECT account_name FROM site.provider_tokens WHERE provider = 'twitch-bot'`)).rows.length;

  // Who may: nobody signed out, no viewer, no other site's page.
  for (const [me, status] of [[null, 401], [VIEWER, 403]] as const) {
    S.me = me;
    for (const res of [await admin.GET(), await admin.POST(own("POST")), await admin.DELETE(own("DELETE"))]) assert.equal(res.status, status);
  }
  S.me = ADMIN;
  const foreign = (method: string) => new Request("https://site.test/api/admin/twitch-bot", { method, headers: { "sec-fetch-site": "cross-site" } });
  assert.equal((await admin.POST(foreign("POST"))).status, 403);
  assert.equal((await admin.DELETE(foreign("DELETE"))).status, 403);
  assert.equal(S.jar.size, 0);

  // Declined at Twitch.
  let state = await start();
  assert.equal(await back({ error: "access_denied", error_description: "x", state }), "/admin?at=twitch&bot=cancelled");
  assert.equal(S.jar.size, 0, "the state is used once");

  // The return is held to the admin who started it, signed in and still an admin.
  for (const who of [null, ADMIN2, "demoted"] as const) {
    S.me = ADMIN;
    state = await start();
    if (who === "demoted") await pool.query(`UPDATE site.users SET is_admin = false WHERE matrix_id = $1`, [ADMIN]);
    else S.me = who;
    assert.equal(await back({ code: "good", state }), "/admin?at=twitch&bot=session", String(who));
    await pool.query(`UPDATE site.users SET is_admin = true WHERE matrix_id = $1`, [ADMIN]);
  }
  S.me = ADMIN;
  // Another state than the sealed one is not this flow's: nothing is exchanged.
  await start();
  assert.equal(await back({ code: "good", state: "somebody-elses" }), "/?error=session_expired&platform=twitch");
  assert.equal(twitch.length, 0, "Twitch was asked for a return that was refused");

  // A viewer's own link in the same browser ends as it always did, and the two never touch each other.
  const link = sealState(LINK_STATE_PURPOSE, { state: "link-state", codeVerifier: "v", matrixId: ADMIN, platform: "twitch" }, ["made-up-session-secret"]);
  S.jar.set(LINK_COOKIE, link);
  assert.equal(await back({ code: "bad", state: "link-state" }), "/?error=token_exchange_failed&platform=twitch");
  assert.ok(S.jar.has(BOT_COOKIE) && !S.jar.has(LINK_COOKIE));
  S.jar.set(LINK_COOKIE, link);
  state = await start();
  assert.equal(await back({ code: "bad", state }), "/admin?at=twitch&bot=failed");
  assert.ok(S.jar.has(LINK_COOKIE) && !S.jar.has(BOT_COOKIE));
  assert.equal(await stored(), 0);

  // Connected.
  state = await start();
  assert.equal(await back({ code: "good", state }), "/admin?at=twitch&bot=connected");
  assert.deepEqual(reloads, [JSON.stringify({ keys: ["platform.twitch.channel"] })]);
  const seen = await admin.GET();
  assert.equal(seen.headers.get("cache-control"), "no-store");
  const text = await seen.text();
  assert.deepEqual(JSON.parse(text), { app: true, state: "connected", name: "caseybot" });

  // The chat reader's ask: by the internal secret only, the admin's session is no key to it.
  for (const auth of [undefined, "Bearer wrong", "made-up-internal"]) assert.equal((await ask(auth)).status, 401);
  const res = await ask("Bearer made-up-internal", { rejected: "not-a-hash" });
  assert.equal(res.headers.get("cache-control"), "no-store");
  const given = await res.text();
  assert.equal((JSON.parse(given) as { token: string }).token, "access-secret-1");
  assert.ok(!given.includes("refresh-secret"));

  // Disconnected.
  assert.equal((await admin.DELETE(own("DELETE"))).status, 200);
  assert.equal(await stored(), 0);
  assert.equal(twitch.at(-1)!.url, "https://id.twitch.tv/oauth2/revoke");
  assert.equal(new URLSearchParams(twitch.at(-1)!.body).get("token"), "access-secret-1");
  assert.deepEqual(await (await ask("Bearer made-up-internal")).json(), { state: "none" });

  assert.ok(lines.some((l) => l.includes("[twitch-bot] connected")), "vacuity: the log was read");
  for (const s of SECRETS) {
    assert.ok(!lines.some((l) => l.includes(s)), `${s} in a log line`);
    assert.ok(!twitch.some((x) => x.url.includes(s)), `${s} in a URL`);
    assert.ok(!text.includes(s), `${s} in the admin's answer`);
  }
});
