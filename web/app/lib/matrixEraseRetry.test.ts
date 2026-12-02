// A2-06: a deleted account whose Matrix half failed is not left to an operator who is never told.
// The site retries the Matrix erase (matrixEraseRetry.ts) until it lands, and the Doctor counts the
// ones still waiting. Executed with an injectable query and erase, and its SQL on the real schema
// (SQL_PARSE_DATABASE_URL — a replayed throwaway database; CI sets it; never prod).
// Run: node --test app/lib/matrixEraseRetry.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import { retryPendingMatrixErasures, PENDING_MATRIX_ERASE_SQL, PENDING_MATRIX_ERASE_COUNT_SQL, EARLIER_DELETIONS_SQL, sweepEarlierDeletionLinks, type RetryDeps } from "./matrixEraseRetry.ts";

type Row = { matrix_id: string; site_erased_at: Date | null; matrix_erased_at: Date | null; matrix_error: string | null };

function table(rows: Row[]) {
  const t = new Map(rows.map((r) => [r.matrix_id, { ...r }]));
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql === EARLIER_DELETIONS_SQL) {
      return { rows: [...t.values()].filter((r) => r.site_erased_at !== null && r.matrix_erased_at !== null).map((r) => ({ matrix_id: r.matrix_id })) };
    }
    if (sql === PENDING_MATRIX_ERASE_SQL) {
      return { rows: [...t.values()].filter((r) => r.matrix_error !== null && r.matrix_erased_at === null && r.site_erased_at !== null).map((r) => ({ matrix_id: r.matrix_id })) };
    }
    if (/^UPDATE site\.account_deletions SET matrix_erased_at = now\(\), matrix_error = NULL WHERE matrix_id = \$1$/.test(sql)) {
      const r = t.get(params[0] as string); if (r) { r.matrix_erased_at = new Date(); r.matrix_error = null; }
      return { rows: [] };
    }
    if (/^UPDATE site\.account_deletions SET matrix_error = \$2 WHERE matrix_id = \$1$/.test(sql)) {
      const r = t.get(params[0] as string); if (r) r.matrix_error = params[1] as string;
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  return { t, query };
}

const pending = (id: string, error = "unreachable"): Row => ({ matrix_id: id, site_erased_at: new Date(), matrix_erased_at: null, matrix_error: error });

function deps(q: ReturnType<typeof table>["query"], erase: RetryDeps["erase"]): RetryDeps {
  return { query: q, erase, log: () => {} };
}

test("a pending Matrix erase that now succeeds is finished: erased_at set, error cleared", async () => {
  const db = table([pending("@a:site.test"), { ...pending("@done:site.test"), matrix_erased_at: new Date(), matrix_error: null }]);
  const asked: string[] = [];
  const out = await retryPendingMatrixErasures(deps(db.query, async (id) => { asked.push(id); return { ok: true }; }));
  assert.deepEqual(asked, ["@a:site.test"], "only the pending one is asked about");
  assert.deepEqual(out, { finished: 1, stillPending: 0 });
  assert.ok(db.t.get("@a:site.test")?.matrix_erased_at);
  assert.equal(db.t.get("@a:site.test")?.matrix_error, null);
});

test("a deletion whose site half has not finished is not touched (the person can still retry it themselves)", async () => {
  const db = table([{ ...pending("@half:site.test"), site_erased_at: null }]);
  const out = await retryPendingMatrixErasures(deps(db.query, async () => assert.fail("asked")));
  assert.deepEqual(out, { finished: 0, stillPending: 0 });
});

test("retry: one that still fails keeps waiting with the newest reason, and a later run finishes it", async () => {
  const db = table([pending("@b:site.test", "unreachable")]);
  let ok = false;
  const erase: RetryDeps["erase"] = async () => (ok ? { ok: true } : { ok: false, code: "not_allowed" });
  assert.deepEqual(await retryPendingMatrixErasures(deps(db.query, erase)), { finished: 0, stillPending: 1 });
  assert.equal(db.t.get("@b:site.test")?.matrix_error, "not_allowed");
  ok = true;
  assert.deepEqual(await retryPendingMatrixErasures(deps(db.query, erase)), { finished: 1, stillPending: 0 });
});

test("an erase that throws counts as still pending and never stops the others", async () => {
  const db = table([pending("@c:site.test"), pending("@d:site.test")]);
  const out = await retryPendingMatrixErasures(deps(db.query, async (id) => { if (id === "@c:site.test") throw new Error("boom"); return { ok: true }; }));
  assert.deepEqual(out, { finished: 1, stillPending: 1 });
});

test("restart: what is pending lives in the table, so a new process picks it up", async () => {
  const db = table([pending("@e:site.test")]);
  const fresh = await import(`./matrixEraseRetry.ts?restart=${Date.now()}`) as typeof import("./matrixEraseRetry.ts");
  assert.deepEqual(await fresh.retryPendingMatrixErasures(deps(db.query, async () => ({ ok: true }))), { finished: 1, stillPending: 0 });
});

test("amnesty: deletions finished BEFORE links were removed get their sign-in links cleared once per start — only finished rows, by their stored id; a failure is counted, not thrown", async () => {
  const db = table([
    { ...pending("@old:site.test"), matrix_erased_at: new Date(), matrix_error: null },
    { ...pending("@old2:site.test"), matrix_erased_at: new Date(), matrix_error: null },
    pending("@waiting:site.test"),
    { matrix_id: "@half:site.test", site_erased_at: null, matrix_erased_at: null, matrix_error: null },
  ]);
  const asked: string[] = []; const lines: string[] = [];
  const out = await sweepEarlierDeletionLinks({ query: db.query, log: (l) => lines.push(l),
    removeLinks: async (id) => { asked.push(id); if (id === "@old2:site.test") throw new Error("boom"); return { ok: true }; } });
  assert.deepEqual(asked, ["@old:site.test", "@old2:site.test"], "only rows whose site AND Matrix halves both finished");
  assert.deepEqual(out, { cleared: 1, failed: 1, again: true }, "a row that could not be asked means another pass");
  assert.deepEqual(lines, ["[account] earlier deletions' sign-in links: 1 cleared, 1 not (of 2)"], "counts only, never an id");
  // Nothing to do: no line.
  const none: string[] = [];
  await sweepEarlierDeletionLinks({ query: table([pending("@w:site.test")]).query, log: (l) => none.push(l), removeLinks: async () => ({ ok: true }) });
  assert.deepEqual(none, []);
});

test("amnesty: a sign-in service that cannot be reached stops the pass at its first row (every later row would wait out the same timeout) and asks for another pass", async () => {
  const done = { matrix_erased_at: new Date(), matrix_error: null };
  const db = table([{ ...pending("@a:site.test"), ...done }, { ...pending("@b:site.test"), ...done }, { ...pending("@c:site.test"), ...done }]);
  const asked: string[] = [];
  const out = await sweepEarlierDeletionLinks({ query: db.query, log: () => {},
    removeLinks: async (id) => { asked.push(id); return { ok: false, code: "unreachable" }; } });
  assert.deepEqual(asked, ["@a:site.test"], "stopped after the first row that could not be asked");
  assert.deepEqual(out, { cleared: 0, failed: 1, again: true });
});

test("amnesty: answers that will never change (no such account, still active, another server) are counted and do NOT ask for another pass", async () => {
  const done = { matrix_erased_at: new Date(), matrix_error: null };
  const db = table([{ ...pending("@a:site.test"), ...done }, { ...pending("@b:site.test"), ...done }, { ...pending("@c:site.test"), ...done }, { ...pending("@d:site.test"), ...done }]);
  const codes: Record<string, string> = { "@a:site.test": "no_such_user", "@b:site.test": "still_active", "@c:site.test": "not_this_server" };
  const asked: string[] = [];
  const out = await sweepEarlierDeletionLinks({ query: db.query, log: () => {},
    removeLinks: async (id) => { asked.push(id); return codes[id] ? { ok: false, code: codes[id] } : { ok: true }; } });
  assert.equal(asked.length, 4, "every row asked");
  assert.deepEqual(out, { cleared: 1, failed: 3, again: false });
});

test("amnesty wiring: the sweep runs before the hourly retry, through removeLinksOfDeletedAccount, and is done for this start only once a pass reached the sign-in service", () => {
  const src = readFileSync(new URL("./matrixEraseRetry.ts", import.meta.url), "utf8");
  const run = src.slice(src.indexOf("const run = async () => {"));
  assert.ok(run.indexOf("if (!swept) {") > 0 && run.indexOf("if (!swept) {") < run.indexOf("retryPendingMatrixErasures("));
  assert.match(run, /removeLinks: \(id\) => removeLinksOfDeletedAccount\(id\)/);
  assert.doesNotMatch(run, /swept = true/, "never marked done before the pass ran");
  assert.match(run, /swept = !!out && !out\.again;/, "done only when the pass ran and asked for no other");
});

test("the pending query and its writes on Postgres", async (t) => {
  const url = process.env.SQL_PARSE_DATABASE_URL || "";
  if (!url) {
    assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
    t.skip("SQL_PARSE_DATABASE_URL not set");
    return;
  }
  const c = new Client({ connectionString: url });
  await c.connect();
  const ids = ["@a206test-wait:site.test", "@a206test-half:site.test"];
  try {
    await c.query(`DELETE FROM site.account_deletions WHERE matrix_id = ANY($1)`, [ids]);
    await c.query(`INSERT INTO site.account_deletions (matrix_id, site_erased_at, matrix_error) VALUES ($1, now(), 'unreachable'), ($2, NULL, 'unreachable')`, ids);
    const q = (sql: string, params: unknown[] = []) => c.query(sql, params);
    // The Doctor's count is the same predicate: our pending row is counted, the half one is not.
    const before = (await c.query(PENDING_MATRIX_ERASE_COUNT_SQL)).rows[0] as { n: number; codes: string[] };
    assert.ok(before.n >= 1 && before.codes.includes("unreachable"), JSON.stringify(before));
    const out = await retryPendingMatrixErasures({ query: q, erase: async () => ({ ok: true }), log: () => {} });
    // The amnesty sweep's statement on Postgres: our row, finished now, is one it finds.
    const swept: string[] = [];
    await sweepEarlierDeletionLinks({ query: q, log: () => {}, removeLinks: async (id) => { swept.push(id); return { ok: true }; } });
    assert.ok(swept.includes("@a206test-wait:site.test") && !swept.includes("@a206test-half:site.test"), "the sweep finds the finished row, never the half one");
    // Other rows on the database may be pending too; ours is finished and the half one untouched.
    assert.ok(out.finished >= 1);
    const { rows } = await c.query(`SELECT matrix_id, matrix_erased_at IS NOT NULL AS done, matrix_error FROM site.account_deletions WHERE matrix_id = ANY($1) ORDER BY matrix_id`, [ids]);
    assert.deepEqual(rows, [
      { matrix_id: "@a206test-half:site.test", done: false, matrix_error: "unreachable" },
      { matrix_id: "@a206test-wait:site.test", done: true, matrix_error: null },
    ]);
  } finally {
    await c.query(`DELETE FROM site.account_deletions WHERE matrix_id = ANY($1)`, [ids]);
    await c.end();
  }
});

test("the retry starts at boot, and the viewer is told what actually happens (no promise of a person who is never told)", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { stripComments } = await import("./testSource.ts");
  const boot = stripComments(readFileSync(join(import.meta.dirname, "../../instrumentation.ts"), "utf8"));
  assert.match(boot, /const \{ startMatrixEraseRetry \} = await import\("@\/app\/lib\/matrixEraseRetry"\);\s*startMatrixEraseRetry\(\);/);
  const rawUi = readFileSync(join(import.meta.dirname, "../components/DeleteAccount.tsx"), "utf8");
  const ui = stripComments(rawUi);
  assert.match(ui, /export default function DeleteAccount|export function DeleteAccount/, "vacuity: the component was read");
  assert.doesNotMatch(ui, /removed by (the site's|\$\{siteName\(\)\}'s) operator/, "the old promise is gone");
  // Task 104: the confirm screen says it as a short item of the Deleted list; the result says the line.
  assert.equal((ui.match(/\$\{MATRIX_RETRY_LINE\}/g) ?? []).length, 1, "the result says it");
  assert.match(ui, /"Your community account \(retried hourly\)"/, "the confirm screen says it is retried");
  assert.match(ui, /const MATRIX_RETRY_LINE = "the site keeps trying every hour until it is, and its operator is shown it until then\.";/);
});

test("a deletion attempt that stopped partway is ENDED and told to the operator once per attempt (counts only), and a finished, failed or fresh one never", async (t) => {
  const url = process.env.SQL_PARSE_DATABASE_URL || "";
  if (!url) {
    assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
    t.skip("SQL_PARSE_DATABASE_URL not set");
    return;
  }
  const { noticeStalledDeletions } = await import("./matrixEraseRetry.ts");
  const c = new Client({ connectionString: url });
  await c.connect();
  const ids = ["@stall-old:site.test", "@stall-fresh:site.test", "@stall-failed:site.test", "@stall-done:site.test"];
  try {
    await c.query(`DELETE FROM site.account_deletions WHERE matrix_id = ANY($1)`, [ids]);
    await c.query(`INSERT INTO site.account_deletions (matrix_id, attempt_started_at, attempt_ended_at, site_erased_at) VALUES
      ($1, now() - interval '2 hours', NULL, NULL), ($2, now() - interval '5 minutes', NULL, NULL),
      ($3, now() - interval '2 hours', now() - interval '110 minutes', NULL), ($4, now() - interval '2 hours', now(), now())`, ids);
    const said: { key: string; message: string }[] = [];
    const deps = { query: (sql: string, params: unknown[] = []) => c.query(sql, params), notify: async (n: { key: string; title: string; message: string }) => { said.push(n); } };
    const first = await noticeStalledDeletions(deps);
    assert.ok(first >= 1);
    assert.equal(said.length, 1);
    assert.equal(said[0]!.key, "account.deletion-stalled");
    assert.ok(said[0]!.message.length <= 200, "longer than the notify route keeps");
    assert.ok(!ids.some((id) => said[0]!.message.includes(id)), "the notice names an account");
    const marked = (await c.query(`SELECT matrix_id FROM site.account_deletions WHERE matrix_id = ANY($1) AND stall_notified_at IS NOT NULL ORDER BY 1`, [ids])).rows.map((r) => r.matrix_id);
    assert.deepEqual(marked, ["@stall-old:site.test"], "a fresh, failed or finished attempt was reported as stalled");
    // …and ENDED (an attempt cannot legitimately last an hour; the person still exists): holds nothing any more.
    assert.deepEqual((await c.query(`SELECT attempt_outcome, attempt_ended_at IS NOT NULL AS ended FROM site.account_deletions WHERE matrix_id = $1`, [ids[0]])).rows,
      [{ attempt_outcome: "stalled", ended: true }], "a stalled attempt was reported but kept holding the person's deliveries");
    // retry: the same stalled attempt is not told twice; a NEW attempt of it starts the count again.
    assert.equal(await noticeStalledDeletions(deps), 0);
    assert.equal(said.length, 1);
  } finally {
    await c.query(`DELETE FROM site.account_deletions WHERE matrix_id = ANY($1)`, [ids]).catch(() => {});
    await c.end();
  }
});
