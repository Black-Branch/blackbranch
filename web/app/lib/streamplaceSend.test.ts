// A stream.place link whose saved session has ended (streamplaceSend.ts). 2026-12-07: one link's
// session died, and all 105 of its copies over four hours came back `send_failed` — each one tried
// again, the person never told. Now: the first dead-session throw marks the row and answers
// needs_reconnect (one note with Reconnect); a marked row answers it without calling the library;
// any other throw marks nothing and stays send_failed.
//
// The dead-session errors are the library's own: a real NodeOAuthClient restoring a DID whose
// session is gone throws exactly what the journal showed ("The session was deleted by another
// process"), and the refresh, revoked and invalid classes are the installed package's.
// The last test writes and reads the real schema (SQL_PARSE_DATABASE_URL, set in CI).
//
// Run: node --test app/lib/streamplaceSend.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { NodeOAuthClient, TokenInvalidError, TokenRefreshError, TokenRevokedError } from "@atproto/oauth-client-node";
import { createStreamplaceSender, type StreamplaceDeps } from "./streamplaceSend.ts";

const DID = "did:plc:testviewerabcdefghijklmn";
const VIEWER = "@casey:site.test";

const memoryStore = <V,>() => {
  const m = new Map<string, V>();
  return { get: async (k: string) => m.get(k), set: async (k: string, v: V) => { m.set(k, v); }, del: async (k: string) => { m.delete(k); } };
};

/** A real client whose session store holds nothing for DID: what a dead link restores to. */
function emptyStoreClient() {
  return new NodeOAuthClient({
    clientMetadata: {
      client_id: "http://localhost",
      redirect_uris: ["http://127.0.0.1/callback"],
      scope: "atproto transition:generic",
      token_endpoint_auth_method: "none",
      dpop_bound_access_tokens: true,
      application_type: "web",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    stateStore: memoryStore(),
    sessionStore: memoryStore(),
  });
}

/** One person's one stream.place row, held in memory and changed by the sender's own statements. */
function harness(post: StreamplaceDeps["post"]) {
  const row = { provider_account_id: DID, refresh_failed_at: null as Date | null };
  const posts: string[] = [];
  const logs: string[] = [];
  const send = createStreamplaceSender({
    query: async <R,>(q: string, params: unknown[]) => {
      if (/^\s*SELECT/.test(q)) return { rows: (params[0] === VIEWER ? [{ ...row }] : []) as unknown as R[] };
      if (/SET refresh_failed_at = now\(\)/.test(q) && params[0] === VIEWER && params[1] === DID) row.refresh_failed_at ??= new Date();
      return { rows: [] };
    },
    post: async (did, text) => { posts.push(did); return post(did, text); },
    log: { error: (...a: unknown[]) => logs.push(a.map(String).join(" ")), warn: (...a: unknown[]) => logs.push(a.map(String).join(" ")) },
  });
  return { send, row, posts, logs };
}

test("12-07: a session the library says was deleted marks the link and answers needs_reconnect, once", async () => {
  const client = emptyStoreClient();
  const h = harness(async (did) => { await client.restore(did); return "at://never"; });
  assert.deepEqual(await h.send(VIEWER, "hello"), { ok: false, error: "needs_reconnect" });
  assert.ok(h.row.refresh_failed_at, "the row is marked");
  assert.equal(h.posts.length, 1);
  // The next 104 messages: no library call, the same answer (the composer skips it after the one note).
  for (let i = 0; i < 3; i++) assert.deepEqual(await h.send(VIEWER, "again"), { ok: false, error: "needs_reconnect" });
  assert.equal(h.posts.length, 1, "a marked link was asked again");
  assert.equal(h.logs.length, 1, "one journal line for the dead session, not one per message");
});

test("the refresh, revoked and invalid token errors each mark the link", async () => {
  for (const make of [() => new TokenRefreshError(DID, "Refresh token expired"), () => new TokenRevokedError(DID), () => new TokenInvalidError(DID)]) {
    const h = harness(async () => { throw make(); });
    assert.deepEqual(await h.send(VIEWER, "hello"), { ok: false, error: "needs_reconnect" }, make().constructor.name);
    assert.ok(h.row.refresh_failed_at, `${make().constructor.name} did not mark the row`);
  }
});

test("a network failure or a server error stays send_failed and marks nothing; the next message tries again", async () => {
  for (const err of [new TypeError("fetch failed"), Object.assign(new Error("Internal Server Error"), { status: 500 })]) {
    const h = harness(async () => { throw err; });
    assert.deepEqual(await h.send(VIEWER, "hello"), { ok: false, error: "send_failed" });
    assert.equal(h.row.refresh_failed_at, null, `${err.message} marked the link dead`);
    await h.send(VIEWER, "again");
    assert.equal(h.posts.length, 2, "a transient failure stopped the next try");
  }
});

test("a live link sends and returns the record's AT-URI; no link is not_linked", async () => {
  const h = harness(async () => `at://${DID}/place.stream.chat.message/abc`);
  assert.deepEqual(await h.send(VIEWER, "hello"), { ok: true, platformMsgId: `at://${DID}/place.stream.chat.message/abc` });
  assert.deepEqual(await h.send("@nobody:site.test", "hello"), { ok: false, error: "not_linked" });
});

// ── against a real Postgres ─────────────────────────────────────────────────

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
// Never production: only a throwaway on this machine (a shell may carry DATABASE_URL = prod).
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;
const RUN = `spsend${process.pid}x${Date.now().toString(36)}`;
// A well-formed did:plc (24 base32 letters) unique to this run: the library refuses any other shape.
const RUN_LETTERS = Array.from(randomBytes(22), (b) => "abcdefghijklmnopqrstuvwxyz"[b % 26]).join("");
const plc = (tag: "a" | "b" | "c") => `did:plc:${RUN_LETTERS}${tag}z`;

test("on the real schema: the dead session marks only that person's row, a marked row is not asked, a live one is preferred", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.accounts WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
  };
  t.after(async () => { await clean(); await pool.end(); });
  const [me, other] = [`@${RUN}a:site.test`, `@${RUN}b:site.test`];
  for (const who of [me, other]) await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
  const addLink = (who: string, did: string) => pool.query(
    `INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id, scope, linked_at, account_display_name)
     VALUES ($1, 'atproto', 'streamplace', $2, 'atproto transition:generic', now(), 'viewer.example.test')`, [who, did]);
  await addLink(me, plc("a"));
  await addLink(other, plc("b"));
  const marked = async (did: string) => (await pool.query<{ m: boolean }>(
    `SELECT refresh_failed_at IS NOT NULL AS m FROM site.accounts WHERE provider = 'streamplace' AND provider_account_id = $1`, [did])).rows[0]?.m;

  const client = emptyStoreClient();
  const posts: string[] = [];
  let dead = true;
  const send = createStreamplaceSender({
    query: async <R,>(q: string, p: unknown[]) => (await pool.query(q, p)) as unknown as { rows: R[] },
    post: async (did) => { posts.push(did); if (dead) await client.restore(did); return `at://${did}/x`; },
    log: { error: () => {}, warn: () => {} },
  });

  assert.deepEqual(await send(me, "hello"), { ok: false, error: "needs_reconnect" });
  assert.equal(await marked(plc("a")), true);
  assert.equal(await marked(plc("b")), false, "another person's link was marked");
  assert.deepEqual(await send(me, "again"), { ok: false, error: "needs_reconnect" });
  assert.equal(posts.length, 1, "a marked row was asked again");

  // An older but live link of the same person is used before the newer dead one.
  dead = false;
  await addLink(me, plc("c"));
  await pool.query(`UPDATE site.accounts SET linked_at = now() - interval '2 days' WHERE provider_account_id = $1`, [plc("c")]);
  assert.deepEqual(await send(me, "hello"), { ok: true, platformMsgId: `at://${plc("c")}/x` });
});
