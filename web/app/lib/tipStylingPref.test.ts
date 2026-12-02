// The remembered "Hide my username styling" choice (ADR 0150, tipStylingPref.ts): per account, off
// by default, saved the moment the box changes, read back to pre-tick the box next time.
//
// The first tests drive a fake query; the last runs the SQL through the real driver against the
// real schema (v178), together with the PayPal capture's RETURNING, because a mock pool accepts
// illegal SQL. That one runs in CI (the web job sets SQL_PARSE_DATABASE_URL); locally point it at a
// throwaway replayed database.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/tipStylingPref.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { createTipStylingPref, READ_TIP_STYLING_SQL, SAVE_TIP_STYLING_SQL } from "./tipStylingPref.ts";

const ME = "@casey:site.test";

function memoryStore() {
  const rows = new Map<string, boolean>([[ME, false]]);
  const query = async (sql: string, params: unknown[]) => {
    const id = params[0] as string;
    if (sql === READ_TIP_STYLING_SQL) return { rows: rows.has(id) ? [{ tip_hide_styling: rows.get(id) }] : [] };
    if (sql === SAVE_TIP_STYLING_SQL) {
      if (!rows.has(id)) return { rows: [], rowCount: 0 };
      rows.set(id, params[1] as boolean);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  return { rows, query };
}

test("default off: an account that never ticked the box reads false; an unknown account reads false", async () => {
  const { query } = memoryStore();
  const pref = createTipStylingPref({ query });
  assert.equal(await pref.read(ME), false);
  assert.equal(await pref.read("@nobody:site.test"), false);
});

test("saved and read back: ticking remembers true, unticking remembers false", async () => {
  const { query } = memoryStore();
  const pref = createTipStylingPref({ query });
  assert.equal(await pref.save(ME, true), true);
  assert.equal(await pref.read(ME), true);
  assert.equal(await pref.save(ME, false), true);
  assert.equal(await pref.read(ME), false);
});

test("restart: the choice lives in the database, not the process — a new instance reads what the old one saved", async () => {
  const store = memoryStore();
  await createTipStylingPref({ query: store.query }).save(ME, true);
  // A fresh instance over the same rows is what a restarted site is.
  assert.equal(await createTipStylingPref({ query: store.query }).read(ME), true);
});

test("retry: saving the same choice twice is the same as once; a failed read falls back to off, never throws", async () => {
  const store = memoryStore();
  const pref = createTipStylingPref({ query: store.query });
  await pref.save(ME, true);
  await pref.save(ME, true);
  assert.equal(await pref.read(ME), true);
  const broken = createTipStylingPref({ query: async () => { throw new Error("db down"); } });
  assert.equal(await broken.read(ME), false);
});

test("the route is thin over this module: GET soft for a signed-out caller, PUT a signed-in boolean only", () => {
  const raw = readFileSync(new URL("../api/me/tip-styling/route.ts", import.meta.url), "utf8");
  assert.match(raw, /createTipStylingPref\(/);
  assert.match(raw, /if \(!session\?\.user\?\.id\) return Response\.json\(\{ hideStyling: false, authed: false \}\);/);
  assert.match(raw, /const matrixId = await requireUser\(\);/);
  assert.match(raw, /typeof body\?\.hideStyling !== "boolean"/);
  assert.doesNotMatch(raw, /site\.donations|support_events|amount/, "the preference route touches no money");
  assert.ok(raw.trimEnd().endsWith("}"), "vacuity anchor: route.ts truncated");
});

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

test("real Postgres (v178): the preference SQL, the PayPal pending row and its capture's RETURNING", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const run = `tipstyle${process.pid}`;
  const who = `@${run}:site.test`;
  const ext = `${run}-order`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.donations WHERE external_id = $1`, [ext]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [who]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);

  const pref = createTipStylingPref({ query: (sql, params) => pool.query(sql, params) });
  assert.equal(await pref.read(who), false, "default off");
  assert.equal(await pref.save(who, true), true);
  assert.equal(await pref.read(who), true);

  // The PayPal order route's INSERT and the capture's UPDATE … RETURNING, as written in the source.
  const orderSrc = readFileSync(new URL("../api/billing/paypal/order/route.ts", import.meta.url), "utf8");
  const insertSql = orderSrc.match(/`(INSERT INTO site\.donations[\s\S]*?)`/)?.[1];
  assert.ok(insertSql, "vacuity: the order INSERT was not found");
  await pool.query(insertSql!, [ext, who, "Casey", "", 500, false, "usd", true]);
  const handlerSrc = readFileSync(new URL("./paypalWebhookHandlers.ts", import.meta.url), "utf8");
  const captureSql = handlerSrc.match(/`(WITH old AS \([\s\S]*?ordered_cents)`/)?.[1];
  assert.ok(captureSql, "vacuity: the capture UPDATE was not found");
  const { rows } = await pool.query(captureSql!, [ext, "CAPTURE-1", 500]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hide_styling, true, "the capture reads the choice back");
  assert.equal(rows[0].matrix_id, who, "the payer is on the row");
  assert.equal(rows[0].anonymous, false);
});
