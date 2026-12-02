// The account settings PUT's upsert, EXECUTED on real Postgres (task 102, second review nit: the
// source scan beside it cannot see the SQL behave). The SQL is read from route.ts itself, so this
// runs the text the route runs. One transaction, rolled back.
// Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/api/me/settings/route.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const route = readFileSync(join(import.meta.dirname, "route.ts"), "utf8");
const upsert = route.slice(route.indexOf("`INSERT INTO site.user_settings") + 1, route.indexOf("updated_at = now()`") + "updated_at = now()".length);

function skipUnlessDb(t: { skip: (m: string) => void }): boolean {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
}

test("vacuity: the route's upsert was found whole", () => {
  assert.match(upsert, /^INSERT INTO site\.user_settings[\s\S]*ON CONFLICT[\s\S]*updated_at = now\(\)$/);
});

test("an old page's save (a blob without home_grid) keeps the stored home_grid; a new page's (Reset: \"\") replaces it; nothing stored stays nothing (real Postgres, rolled back)", async (t) => {
  if (skipUnlessDb(t)) return;
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    const who = "@task102-probe:example.invalid";
    await db.query("INSERT INTO site.users (matrix_id) VALUES ($1)", [who]);
    const put = (blob: Record<string, string>) => db.query(upsert, [who, "desktop", JSON.stringify(blob), "home_grid"]);
    const read = async () => (await db.query("SELECT settings FROM site.user_settings WHERE matrix_id = $1 AND device_class = 'desktop'", [who])).rows[0].settings as Record<string, string>;
    await put({ home_grid: "2:news,me", theme: "a" });
    await put({ home_layout: "1:me", theme: "b" });
    const old = await read();
    assert.equal(old.home_grid, "2:news,me", "kept on an old page's save");
    assert.equal(old.theme, "b", "the rest of that save applies");
    assert.equal(old.home_layout, "1:me");
    await put({ home_grid: "", theme: "c" });
    assert.equal((await read()).home_grid, "", "a Reset replaces it");
    await db.query("DELETE FROM site.user_settings WHERE matrix_id = $1", [who]);
    await put({ theme: "d" });
    assert.ok(!("home_grid" in (await read())), "nothing stored, nothing sent: still nothing");
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    await db.end();
  }
});
