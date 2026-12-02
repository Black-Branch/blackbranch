// A refused refresh (400/401) marks the link expired once and stops asking the platform;
// a transient failure marks nothing; a later success or a relink clears the mark.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./testTsx.ts";

const { createPlatformTokens } = await import("./platformTokens.ts");

type Row = { id: string; provider: string; access_token: string | null; refresh_token: string | null; expires_at: number; refresh_failed_at: Date | null };

function harness(answers: number[]) {
  const row: Row = { id: "acc1", provider: "kick", access_token: "old", refresh_token: "r1", expires_at: 0, refresh_failed_at: null };
  const sql: string[] = [];
  const posts: string[] = [];
  const logs: string[] = [];
  const get = createPlatformTokens({
    query: async <R,>(q: string, params: unknown[]) => {
      sql.push(q.replace(/\s+/g, " ").trim());
      if (/^SELECT/.test(q.trim())) return { rows: [{ ...row }] as unknown as R[] };
      if (/refresh_failed_at = now\(\)/.test(q)) { if (row.refresh_failed_at === null) row.refresh_failed_at = new Date(); return { rows: [] }; }
      if (/SET access_token/.test(q)) { row.access_token = String(params[0]); row.expires_at = Number(params[2]); row.refresh_failed_at = null; return { rows: [] }; }
      return { rows: [] };
    },
    fetch: async (url) => {
      posts.push(url);
      const status = answers.shift() ?? 500;
      return { ok: status === 200, status, json: async () => ({ access_token: "new", expires_in: 3600 }) };
    },
    config: () => ({ clientId: "id", clientSecret: "secret", tokenUrl: "https://id.kick.example/oauth/token" }),
    enc: (v) => v,
    dec: (v) => v,
    now: () => 1_000_000,
    log: { error: (...a: unknown[]) => logs.push(a.join(" ")), warn: (...a: unknown[]) => logs.push(a.join(" ")) },
  });
  return { get, row, sql, posts, logs };
}

test("a 401 refresh marks the link expired and returns null; the next call never asks the platform again", async () => {
  const h = harness([401]);
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), null);
  assert.ok(h.row.refresh_failed_at, "marked");
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0]!, /refused the refresh \(401\)/);
  // Retry: the same send again, and again.
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), null);
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), null);
  assert.equal(h.posts.length, 1, "the platform was asked once, not on every send");
  assert.equal(h.logs.length, 1, "one log line, not one per send");
});

test("a 400 (Twitch's invalid_grant) is the same refusal", async () => {
  const h = harness([400]);
  assert.equal(await h.get("@casey:site.test", "twitch", "acct"), null);
  assert.ok(h.row.refresh_failed_at);
});

test("a transient failure (5xx) marks nothing and the next call tries again", async () => {
  const h = harness([503, 200]);
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), null);
  assert.equal(h.row.refresh_failed_at, null, "not marked");
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), "new", "retry recovers");
  assert.equal(h.posts.length, 2);
});

test("a successful refresh clears an old mark in the same write", async () => {
  const h = harness([200]);
  assert.equal(await h.get("@casey:site.test", "kick", "acct"), "new");
  assert.ok(h.sql.some((q) => /SET access_token = \$1, refresh_token = \$2, expires_at = \$3, refresh_failed_at = NULL/.test(q)));
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("linking again clears the mark; the panel route reports it; the panel offers Reconnect", () => {
  assert.match(read("./platformAccountLink.ts"), /refresh_failed_at\s+= NULL/);
  const route = read("../api/account-links/route.ts");
  assert.match(route, /SELECT provider, provider_account_id, account_display_name, linked_at, scope, refresh_failed_at/);
  assert.match(route, /expired: r\.refresh_failed_at !== null/);
  assert.match(read("../components/LinkedAccountsInline.tsx"), /expired: a\.expired === true/);
  const panel = read("../components/AccountLinkPanel.tsx");
  assert.match(panel, /`Reconnect \$\{label\}`/);
  assert.doesNotMatch(panel, /No platforms configured yet\./, "W19: the empty state says why");
});

test("the column comes from migration v160 and the baseline carries it", () => {
  const mig = readFileSync(new URL("../../../migrations/migrate-v160.sql", import.meta.url), "utf8");
  assert.match(mig, /ALTER TABLE site\.accounts ADD COLUMN IF NOT EXISTS refresh_failed_at TIMESTAMPTZ;/);
  assert.match(mig, /VALUES \(160, /);
  const base = readFileSync(new URL("../../../migrations/baseline/schema.sql", import.meta.url), "utf8");
  assert.match(base, /refresh_failed_at timestamp with time zone/);
  // Vacuity anchor at the END of the migration: COMMIT is its last statement.
  assert.match(mig.trimEnd(), /COMMIT;$/);
});


test("one person's links for a platform come in one fixed order: the preferred account, working ones, newest, then by id", async () => {
  const { orderLinks } = await import("./linkOrder.ts");
  const l = (accountId: string, linkedAt: number, refreshFailed = false) => ({ accountId, scope: null, refreshFailed, linkedAt });
  const rows = [l("b", 1), l("a", 1), l("new", 5), l("dead", 9, true), l("chan", 0)];
  for (const order of [rows, [...rows].reverse()]) {
    assert.deepEqual(orderLinks(order).map((r) => r.accountId), ["new", "a", "b", "chan", "dead"]);
    assert.deepEqual(orderLinks(order, "chan").map((r) => r.accountId), ["chan", "new", "a", "b", "dead"]);
  }
  assert.deepEqual(rows.map((r) => r.accountId), ["b", "a", "new", "dead", "chan"], "the input is left as it was");
});

test("a pinned account picks THAT account's row, in either row order; a missing one is no token", async () => {
  // One site account holding two Kick links (the unique key is the provider account, not the person).
  const rows = [
    { id: "a", provider: "kick", provider_account_id: "other", access_token: "tok-other", refresh_token: "r", expires_at: 9e15, refresh_failed_at: null },
    { id: "b", provider: "kick", provider_account_id: "chan", access_token: "tok-chan", refresh_token: "r", expires_at: 9e15, refresh_failed_at: null },
  ];
  const seen: unknown[][] = [];
  const make = (order: typeof rows) => createPlatformTokens({
    query: async <R,>(q: string, params: unknown[]) => {
      seen.push(params);
      const pinned = /provider_account_id = \$3/.test(q) ? params[2] : undefined;
      return { rows: order.filter((r) => pinned === undefined || r.provider_account_id === pinned).slice(0, 1) as unknown as R[] };
    },
    fetch: async () => { throw new Error("no refresh expected"); },
    config: () => null, enc: (v) => v, dec: (v) => v, now: () => 1_000_000, log: console,
  });
  for (const order of [rows, [...rows].reverse()]) {
    assert.equal(await make(order)("@casey:site.test", "kick", "chan"), "tok-chan", "both row orders give the pinned account's token");
    assert.equal(await make(order)("@casey:site.test", "kick", "gone"), null, "no row for the pinned account is no token, never another row");
  }
});
