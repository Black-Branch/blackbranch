// The sign-in pre-link's writes on a REAL Postgres (the replayed schema): the identity mode of the
// one claim path (platformAccountLink.ts), the remembered unlink (platformUnlink.ts →
// site.prelink_marks, v180), and the whole pre-link (signinPrelink.ts) with the real claim.
//   • first sign-in links: the same rows a manual link makes, minus a posting token;
//   • the next sign-in (RETRY) is a no-op, and never touches a connected link's tokens;
//   • both conflict directions are refused and change nothing;
//   • an unlink is remembered by account; linking by hand undoes it; RESTART (a new pool) keeps it;
//   • the posting step (a connect by the holder) turns an identity link into a connected one;
//   • a connect of ANOTHER account while an identity link is held is refused;
//   • the posting predicate (IDENTITY_ONLY_SQL) leaves an identity link out of the chat fan-out.
// Runs in CI (web job sets SQL_PARSE_DATABASE_URL); locally, a throwaway replayed with
// migrations/replay-into.sh. Run: SQL_PARSE_DATABASE_URL=… node --test app/lib/prelinkClaim.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { claimPlatformAccount, IDENTITY_ONLY_SQL, type LinkClaim } from "./platformAccountLink.ts";
import { unlinkPlatformAccount, transactionOn } from "./platformUnlink.ts";
import { prelinkOnSignIn } from "./signinPrelink.ts";
import type { MasAdmin } from "./matrixMasAdmin.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
// Never production: only a throwaway on this machine (a shell may carry DATABASE_URL = prod).
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;
const RUN = `prl${process.pid}x${Date.now().toString(36)}`;

const identity = (matrixId: string, platformUserId: string, platform = "twitch"): LinkClaim => ({
  matrixId, platform, platformUserId, displayName: "AliceTV",
  accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true,
});
const connect = (matrixId: string, platformUserId: string, token = "enc:A"): LinkClaim => ({
  matrixId, platform: "twitch", platformUserId, displayName: "alicetv",
  accessToken: token, refreshToken: "enc:R", expiresAt: 1_900_000_000_000, scope: "chat:read user:write:chat",
});

test("sign-in pre-link on the real schema", { skip }, async (t) => {
  let pool = new Pool({ connectionString: DB_URL, max: 4 });
  let seq = 0;
  const ids = () => `${RUN}${++seq}`;
  const canonicals: string[] = [];
  const clean = async () => {
    await pool.query(`DELETE FROM site.prelink_marks WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM site.accounts WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM stream.links WHERE platform_id LIKE $1`, [`${RUN}%`]);
    if (canonicals.length) await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [canonicals]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const user = async () => {
    const who = `@${ids()}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
    return who;
  };
  const chatted = async () => {
    const pid = ids();
    const canonical = (Date.now().toString(16) + seq.toString(16)).slice(-12).padStart(12, "0");
    canonicals.push(canonical);
    await pool.query(`INSERT INTO stream.users (id) VALUES ($1)`, [canonical]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('twitch', $1, $2)`, [pid, canonical]);
    return { pid, canonical };
  };
  const rows = async (who: string) => ({
    accounts: (await pool.query(`SELECT provider, provider_account_id, type, access_token, refresh_token, scope, account_display_name
      FROM site.accounts WHERE matrix_id = $1 ORDER BY provider, provider_account_id`, [who])).rows,
    links: (await pool.query(`SELECT platform, platform_id, canonical_id FROM site.platform_links WHERE matrix_id = $1 ORDER BY platform`, [who])).rows,
    marks: (await pool.query(`SELECT platform, platform_id, kind FROM site.prelink_marks WHERE matrix_id = $1 ORDER BY platform, platform_id`, [who])).rows,
  });
  const unlink = (who: string, platform = "twitch", on: Pick<Pool, "connect" | "query"> = pool) => unlinkPlatformAccount(who, platform, {
    query: (sql, params) => on.query(sql, params),
    transaction: transactionOn(on),
    streamUnlink: async () => 404, revoke: async () => {}, decrypt: (v) => v,
  });
  /** `pool`, but the first statement matching `at` waits for `release()` (after reporting `reached`). */
  const gated = (at: RegExp) => {
    let release!: () => void; let reached!: () => void;
    const open = new Promise<void>((r) => { release = r; });
    const hit = new Promise<void>((r) => { reached = r; });
    let armed = true;
    const wrap = <C extends { query: (...a: never[]) => unknown }>(c: C): C => new Proxy(c, {
      get(target, k, r) {
        if (k !== "query") return Reflect.get(target, k, r);
        return async (sql: string, params?: unknown[]) => {
          if (armed && typeof sql === "string" && at.test(sql)) { armed = false; reached(); await open; }
          return (target.query as unknown as (s: string, p?: unknown[]) => Promise<unknown>)(sql, params);
        };
      },
    });
    const p = { connect: async () => wrap(await pool.connect()), query: (sql: string, params?: unknown[]) => pool.query(sql, params) };
    return { pool: p as unknown as Pool, release, reached: hit };
  };
  const settledWithin = async (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), ms))]);

  await t.test("first sign-in links the identity: the manual link's rows, no posting token; the RETRY is a no-op", async () => {
    const [a, b] = [await user(), await user()];
    const { pid, canonical } = await chatted();
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: true, canonicalId: canonical, created: true });
    const got = await rows(a);
    assert.deepEqual(got.accounts, [{ provider: "twitch", provider_account_id: pid, type: "oauth", access_token: null, refresh_token: null, scope: null, account_display_name: "AliceTV" }]);
    assert.deepEqual(got.links, [{ platform: "twitch", platform_id: pid, canonical_id: canonical }], "the stream identity is not bound as a manual link binds it");
    // The same binding a manual link would make (ban hold, consent and stats read platform_links).
    await claimPlatformAccount(pool, connect(b, (await chatted()).pid));
    assert.deepEqual(Object.keys((await rows(b)).links[0]!), Object.keys(got.links[0]!));
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: true, canonicalId: canonical, created: false }, "the RETRY changed something");
    assert.deepEqual(await rows(a), got);
  });

  await t.test("never chatted: the account row alone, bound later the same way a manual link is", async () => {
    const a = await user();
    const pid = ids();
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: true, canonicalId: null, created: true });
    assert.deepEqual((await rows(a)).links, []);
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: true, canonicalId: null, created: false });
  });

  await t.test("a sign-in never touches a CONNECTED link's tokens", async () => {
    const a = await user();
    const { pid } = await chatted();
    await claimPlatformAccount(pool, connect(a, pid, "enc:keep"));
    const before = await rows(a);
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: true, canonicalId: before.links[0]!.canonical_id, created: false });
    assert.deepEqual(await rows(a), before);
  });

  await t.test("held by another site account: refused, nothing changes, the holder keeps it", async () => {
    const [a, b] = [await user(), await user()];
    const { pid } = await chatted();
    await claimPlatformAccount(pool, connect(a, pid));
    const held = await rows(a);
    assert.deepEqual(await claimPlatformAccount(pool, identity(b, pid)), { linked: false, owner: a });
    assert.deepEqual(await rows(b), { accounts: [], links: [], marks: [] });
    assert.deepEqual(await rows(a), held);
  });

  await t.test("this account already holds a DIFFERENT account of that platform: refused, nothing changes", async () => {
    const a = await user();
    const mine = await chatted();
    const other = await chatted();
    await claimPlatformAccount(pool, connect(a, mine.pid));
    const before = await rows(a);
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, other.pid)), { linked: false, owner: null, reason: "other_account_here" });
    assert.deepEqual(await rows(a), before);
    // …also when the account they hold came from a sign-in.
    const c = await user();
    await claimPlatformAccount(pool, identity(c, mine.pid + "c"));
    assert.equal((await claimPlatformAccount(pool, identity(c, other.pid + "c"))).linked, false);
  });

  await t.test("an unlink is remembered by account: not re-linked by a sign-in, also after a RESTART; a hand link undoes it", async () => {
    const a = await user();
    const { pid, canonical } = await chatted();
    await claimPlatformAccount(pool, identity(a, pid));
    assert.deepEqual(await unlink(a), { ok: true });
    assert.deepEqual(await rows(a), { accounts: [], links: [], marks: [{ platform: "twitch", platform_id: pid, kind: "unlinked" }] });
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: false, owner: null, reason: "unlinked" });
    // RESTART: nothing is held in the process — a new pool (a new server) reads the same mark.
    await pool.end();
    pool = new Pool({ connectionString: DB_URL, max: 4 });
    assert.deepEqual(await claimPlatformAccount(pool, identity(a, pid)), { linked: false, owner: null, reason: "unlinked" });
    assert.deepEqual((await rows(a)).accounts, []);
    // Another account of the platform is a new proof.
    const other = ids();
    assert.equal((await claimPlatformAccount(pool, identity(a, other))).linked, true);
    await unlink(a);
    // Linking the first one by hand is the person's choice: the mark for it goes, the other's stays.
    assert.deepEqual(await claimPlatformAccount(pool, connect(a, pid)), { linked: true, canonicalId: canonical });
    assert.deepEqual((await rows(a)).marks, [{ platform: "twitch", platform_id: other, kind: "unlinked" }]);
  });

  await t.test("the posting step: a connect by the holder fills in the tokens; another account's connect is refused", async () => {
    const a = await user();
    const { pid } = await chatted();
    await claimPlatformAccount(pool, identity(a, pid));
    assert.deepEqual(await claimPlatformAccount(pool, connect(a, ids(), "enc:B")), { linked: false, owner: null, reason: "other_account_here" });
    assert.equal((await rows(a)).accounts.length, 1, "a second Twitch row was added beside the identity link");
    assert.equal((await claimPlatformAccount(pool, connect(a, pid, "enc:post"))).linked, true);
    const [acct] = (await rows(a)).accounts;
    assert.equal(acct!.access_token, "enc:post");
    assert.equal(acct!.scope, "chat:read user:write:chat");
  });

  await t.test("the posting predicate: an identity link is no chat destination; a connected one is", async () => {
    const a = await user();
    await claimPlatformAccount(pool, identity(a, ids()));
    const dest = `SELECT DISTINCT provider FROM site.accounts a WHERE matrix_id = $1 AND type IN ('oauth','atproto') AND NOT ${IDENTITY_ONLY_SQL}`;
    assert.deepEqual((await pool.query(dest, [a])).rows, []);
    await pool.query(`INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id) VALUES ($1, 'atproto', 'streamplace', $2)`, [a, `did:plc:${ids()}`]);
    assert.deepEqual((await pool.query(dest, [a])).rows, [{ provider: "streamplace" }], "a stream.place link (no token by design) was taken for an identity link");
  });

  await t.test("the whole pre-link with the real claim: a sign-in through Twitch links it; a second sign-in is a no-op", async () => {
    const a = await user();
    const { pid, canonical } = await chatted();
    // The subject must be a Twitch id; this run's ids carry letters, so the chatter gets a numeric one.
    const numeric = String(Date.now()) + String(seq);
    await pool.query(`UPDATE stream.links SET platform_id = $1 WHERE platform = 'twitch' AND platform_id = $2`, [numeric, pid]);
    const merges: string[] = [];
    const deps = {
      admin: proofAdmin(a.slice(1, -":site.test".length), [{ provider_id: "01M6W7E48SP2C7JKD41P73GKF0", subject: numeric, user_id: MAS_USER }]),
      serverName: "site.test",
      claim: (c: LinkClaim) => claimPlatformAccount(pool, c),
      query: (sql: string, params: unknown[]) => pool.query(sql, params),
      merge: async (m: string) => { merges.push(m); },
      log: { warn: () => {} },
    };
    try {
      assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "linked" });
      assert.deepEqual((await rows(a)).links, [{ platform: "twitch", platform_id: numeric, canonical_id: canonical }]);
      assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "already" });
      assert.deepEqual(merges, [a]);
      // Unlinked on purpose, then signs in again: stays unlinked, and no refusal line is shown for it.
      await unlink(a);
      assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "unlinked" });
      assert.deepEqual(await rows(a), { accounts: [], links: [], marks: [{ platform: "twitch", platform_id: numeric, kind: "unlinked" }] });
    } finally {
      await pool.query(`DELETE FROM stream.links WHERE platform_id = $1`, [numeric]);
    }
  });

  await t.test("a refusal is marked once and cleared when a later sign-in links the platform", async () => {
    const [a, b] = [await user(), await user()];
    const numeric = String(Date.now()) + "7" + String(seq);
    await claimPlatformAccount(pool, connect(b, numeric));
    const deps = {
      admin: proofAdmin(a.slice(1, -":site.test".length), [{ provider_id: "01M6W7E48SP2C7JKD41P73GKF0", subject: numeric, user_id: MAS_USER }]),
      serverName: "site.test", claim: (c: LinkClaim) => claimPlatformAccount(pool, c),
      query: (sql: string, params: unknown[]) => pool.query(sql, params), merge: async () => {}, log: { warn: () => {} },
    };
    assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "held_elsewhere" });
    assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "held_elsewhere" });
    assert.deepEqual((await rows(a)).marks, [{ platform: "twitch", platform_id: numeric, kind: "held_elsewhere" }]);
    await unlink(b);
    assert.deepEqual(await prelinkOnSignIn(a, deps), { twitch: "linked" });
    assert.deepEqual((await rows(a)).marks, []);
  });

  // An Unlink on one device racing a sign-in on another (reviewer should-fix): both serialise on the
  // claim's per-account lock, so the end state is always the unlink, with its mark, and no merge
  // follows it.
  const signInRace = async () => {
    const a = await user();
    const { canonical } = await chatted();
    const numeric = String(Date.now()) + "9" + String(seq);
    await pool.query(`UPDATE stream.links SET platform_id = $1 WHERE canonical = $2`, [numeric, canonical]);
    await claimPlatformAccount(pool, identity(a, numeric));
    const merges: string[] = [];
    const deps = (on: Pool) => ({
      admin: proofAdmin(a.slice(1, -":site.test".length), [{ provider_id: "01M6W7E48SP2C7JKD41P73GKF0", subject: numeric, user_id: MAS_USER }]),
      serverName: "site.test", claim: (c: LinkClaim) => claimPlatformAccount(on, c),
      query: (sql: string, params: unknown[]) => on.query(sql, params), merge: async (m: string) => { merges.push(m); }, log: { warn: () => {} },
    });
    return { a, numeric, merges, deps, done: () => pool.query(`DELETE FROM stream.links WHERE platform_id = $1`, [numeric]) };
  };
  const unlinkedState = (pid: string) => ({ accounts: [], links: [], marks: [{ platform: "twitch", platform_id: pid, kind: "unlinked" }] });

  await t.test("RACE: the unlink lands between the sign-in's refusal read and its insert — it waits, and wins", async () => {
    const r = await signInRace();
    try {
      // The sign-in stops right after reading its refusals (no mark yet), before its insert.
      const g = gated(/INSERT INTO site\.accounts \(matrix_id, type, provider, provider_account_id, linked_at/);
      const signIn = prelinkOnSignIn(r.a, r.deps(g.pool));
      await g.reached;
      const off = unlink(r.a);
      const raced = await settledWithin(off, 400);
      g.release(); // before any assertion: a red must end, never hang on the held sign-in
      assert.equal(raced, false, "the unlink finished while a sign-in held the account (no shared lock)");
      assert.deepEqual(await signIn, { twitch: "already" });
      assert.deepEqual(await off, { ok: true });
      assert.deepEqual(await rows(r.a), unlinkedState(r.numeric), "the account was linked back after the unlink");
      assert.deepEqual(r.merges, [], "identities were merged around an unlink");
      // The next sign-in keeps it unlinked.
      assert.deepEqual(await prelinkOnSignIn(r.a, r.deps(pool)), { twitch: "unlinked" });
      assert.deepEqual(r.merges, []);
    } finally { await r.done(); }
  });

  await t.test("RACE: the unlink commits first while a sign-in is waiting — the sign-in is refused, nothing comes back", async () => {
    const r = await signInRace();
    try {
      // The unlink stops after its writes, before COMMIT; a sign-in starts meanwhile.
      const g = gated(/^COMMIT$/);
      const off = unlink(r.a, "twitch", g.pool);
      await g.reached;
      const signIn = prelinkOnSignIn(r.a, r.deps(pool));
      const raced = await settledWithin(signIn, 400);
      g.release(); // before any assertion: a red must end, never hang on the held unlink
      assert.equal(raced, false, "the sign-in did not wait for the unlink's lock");
      assert.deepEqual(await off, { ok: true });
      assert.deepEqual(await signIn, { twitch: "unlinked" });
      assert.deepEqual(await rows(r.a), unlinkedState(r.numeric));
      assert.deepEqual(r.merges, []);
    } finally { await r.done(); }
  });

  await t.test("a manual connect is unchanged by the unlink lock: it links again and clears the mark", async () => {
    const r = await signInRace();
    try {
      await unlink(r.a);
      assert.equal((await claimPlatformAccount(pool, connect(r.a, r.numeric))).linked, true);
      assert.deepEqual((await rows(r.a)).marks, []);
    } finally { await r.done(); }
  });
});

const MAS_USER = "01M71EQ1QKVTDHYXMH9N4TQHEX";

/** A MAS admin API holding these upstream links for the account `username`. */
function proofAdmin(username: string, links: { provider_id: string; subject: string; user_id: string }[]): MasAdmin {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  return {
    base: "https://mas.test/api/admin/v1",
    token: async () => ({ ok: true, token: "t" }),
    fetch: (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith(`/users/by-username/${encodeURIComponent(username)}`)) return json({ data: { id: MAS_USER, attributes: { deactivated_at: null } } });
      if (u.pathname.endsWith("/upstream-oauth-links")) {
        return json({ data: links.map((l, i) => ({ type: "upstream-oauth-link", id: `01M71EQ1RC2RGQF7M5C7MNZN${String(i).padStart(2, "0")}`, attributes: { ...l, human_account_name: "AliceTV" } })) });
      }
      const pid = u.pathname.split("/").at(-1);
      return json({ data: { id: pid, attributes: { issuer: "https://id.twitch.tv/oauth2" } } });
    }) as typeof fetch,
  };
}
