// DELETE /api/account-links, RUN on the real schema: unlinking a platform account takes its link rows
// and the subscription held through it, keeps every other one, and tells the sponsor pool to read the
// links again. A failed stream-api call changes nothing.
// Locally: SQL_PARSE_DATABASE_URL=… node --test app/api/account-links/unlink.db.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../lib/testStubs.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The route writes through the site's own pool (lib/db.ts), made from DATABASE_URL at import.
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const RUN = `ul${process.pid}x${Date.now().toString(36)}`;
const ME = `@${RUN}:site.test`;
const S = { calls: [] as string[], split: 200 };
(globalThis as unknown as { __unlink: typeof S & { me: string } }).__unlink = Object.assign(S, { me: ME });
stubModules({
  "@/app/lib/authGuard": `export const requireUser = async () => globalThis.__unlink.me;`,
  "@/app/lib/admin": `export const isModUser = async () => false;`,
  "@/app/lib/platformRevoke": `export async function revokePlatformGrant() {}`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path) { const s = globalThis.__unlink; s.calls.push(path); return new Response("", { status: path === "/identity/unlink" ? s.split : 200 }); }
    export async function notifyBadgesChanged() {}`,
});

test("unlinking a platform account on the site", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const { DELETE } = await import("./route.ts");
  const pool = (await import("../../../lib/db.ts")).default;
  const clean = async () => {
    for (const table of ["subscription_records", "prelink_marks", "accounts", "users"]) await pool.query(`DELETE FROM site.${table} WHERE matrix_id = $1`, [ME]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [ME]);
  for (const p of ["twitch", "kick"]) {
    await pool.query(`INSERT INTO site.accounts (matrix_id, provider, provider_account_id, type) VALUES ($1, $2, $3, 'oauth')`, [ME, p, `${RUN}${p}`]);
    await pool.query(`INSERT INTO site.subscription_records (provider, external_id, matrix_id, tier, status, provider_status, source_event_at, renews) VALUES ($1, $2, $3, 'supporter', 'active', 'x', now(), true)`, [p, `${RUN}${p}`, ME]);
  }
  const held = async () => ({
    links: (await pool.query(`SELECT provider FROM site.accounts WHERE matrix_id = $1 ORDER BY 1`, [ME])).rows.map((r) => r.provider),
    records: (await pool.query(`SELECT provider FROM site.subscription_records WHERE matrix_id = $1 ORDER BY 1`, [ME])).rows.map((r) => r.provider),
  });
  const unlink = () => DELETE(new Request("https://site.test/api/account-links", { method: "DELETE", body: JSON.stringify({ platform: "twitch" }) }));

  S.split = 500;
  assert.equal((await unlink()).status, 503);
  assert.deepEqual(await held(), { links: ["kick", "twitch"], records: ["kick", "twitch"] });
  S.split = 200; S.calls = [];
  assert.equal((await unlink()).status, 200);
  assert.deepEqual(await held(), { links: ["kick"], records: ["kick"] });
  assert.deepEqual(S.calls, ["/identity/unlink", "/sponsors/links-changed"]);
});
