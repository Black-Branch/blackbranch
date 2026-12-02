// While a pooled client is held (a transaction with its advisory locks), nothing in task 71's paths
// asks the pool for anything — not a query, not a second connection — and every such transaction
// bounds its lock waits (lockWait.ts). The re-reviewer's blocker on 37da029a..f2c81510: Unlink's
// locked step read the ban through `pool.query`, so ten concurrent Unlinks by one person held all ten
// connections of web's pool (each waiting on the viewer lock) while the holder waited for an eleventh,
// for ever. patreon.test.ts "round 14" runs that burst on a real Postgres; this scan holds the shape.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(WEB, rel), "utf8");
/** The text between `from` and `to` (both must exist, in that order). */
function span(src: string, from: string, to: string, what: string): string {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `${what}: start not found (${from.slice(0, 50)})`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `${what}: end not found (${to.slice(0, 50)})`);
  return src.slice(a + from.length, b);
}
const POOL_CALL = /\b(?:deps\.)?pool\.(?:query|connect)\s*\(/;

test("no task-71 transaction asks the pool for a query or a second connection while it holds a client, and each bounds its lock waits", () => {
  const patreon = read("app/lib/subscriptions/patreon.ts");
  const observe = span(patreon, "client = await deps.pool.connect();", "client?.release(rollbackErr);", "observe");
  const link = span(patreon, span(patreon, "async function link(", "try {", "link head") + "try {", "client.release(rollbackErr);", "link");
  const unlink = span(patreon, "async function unlink(", "async function finishUnlinks(", "unlink");
  for (const [name, body] of [["observe", observe], ["link", link]] as const) {
    assert.doesNotMatch(body, POOL_CALL, `${name} asks the pool while it holds a client`);
    assert.match(body, /await client\.query\(lockTimeoutSql\(deps\.lockWaitMs\)\);/, `${name} does not bound its lock waits`);
  }
  // Unlink: its ONE connection is locked()'s; every step runs on that client, the refusal included.
  assert.equal([...unlink.matchAll(/\bpool\.(?:query|connect)\s*\(/g)].length, 1, "unlink asks the pool more than once (only locked() may connect)");
  assert.match(unlink, /async function locked<T>[\s\S]*?const client = await deps\.pool\.connect\(\);/);
  assert.match(unlink, /deps\.unlinkRefusal\?\.\(matrixId, \(sql, params\) => c\.query\(sql, params\)/, "the refusal is not read on the locked client");
  assert.match(unlink, /await client\.query\(lockTimeoutSql\(deps\.lockWaitMs\)\);\s*await lockViewer\(client, matrixId\);/);
  // The production binding passes the caller's query on — it never reaches for the pool itself.
  const binding = span(patreon, "unlinkRefusal: async (matrixId, q) => {", "},", "the refusal's binding");
  assert.doesNotMatch(binding, POOL_CALL, "the refusal's binding reads the ban through the pool");

  const deletion = read("app/lib/accountDeletion.ts");
  const start = span(deletion, "export async function startAttempt(", "c.release(rollbackErr);", "startAttempt");
  assert.equal([...start.matchAll(/\b(?:db|pool)\.(?:query|connect)\s*\(/g)].length, 1, "startAttempt asks the pool more than once");
  assert.match(start, /await c\.query\(lockTimeoutSql\(lockWaitMs\)\);/);
  const site = span(deletion, "// 2. The site, in one transaction.", "if (!released) client.release(rollbackErr);", "the site transaction");
  assert.match(site, /await client\.query\(lockTimeoutSql\(\)\);/, "the site transaction does not bound its lock waits");
  // Its one connection, and nothing else from the pool while it is held: endAttempt runs on the held
  // client, or on the pool only once that client has been released.
  assert.equal([...site.matchAll(new RegExp(POOL_CALL.source, "g"))].length, 1, "the site transaction asks the pool beyond its own connection");
  assert.match(site, /const client = await pool\.connect\(\);/);
  const ends = [...site.matchAll(/endAttempt\(([^;]*)\)/g)].map((m) => m[1] ?? "");
  assert.ok(ends.length >= 2, `vacuity: ${ends.length} endAttempt calls found in the site transaction`);
  for (const args of ends) assert.match(args, /, (?:client|released \? pool : client)\)?(?:\.catch)?/, `an endAttempt in the site transaction runs on the pool: endAttempt(${args})`);
  assert.match(site, /if \(rollbackErr\) \{ client\.release\(rollbackErr\); released = true; \}\s*await endAttempt\(matrixId, attempt, "failed:site", released \? pool : client\)/);

  // Round 15: the shared stream-side removal transaction (platformUnlink.ts transactionOn), Unlink's
  // middle step — it takes `link:<platform>:<id>` too — bounds its wait, destroys a timed-out waiter's
  // connection, and its unlink answers the existing "try again" (Patreon's: "under way") on busy.
  const shared = read("app/lib/platformUnlink.ts");
  const tx = span(shared, "export function transactionOn(", "client.release(rollbackErr);", "transactionOn");
  assert.equal([...tx.matchAll(new RegExp(POOL_CALL.source, "g"))].length, 1, "transactionOn asks the pool more than once");
  assert.match(tx, /await client\.query\("BEGIN"\);\s*await client\.query\(lockTimeoutSql\(lockWaitMs\)\);/, "transactionOn does not bound its lock waits");
  assert.match(tx, /if \(isLockTimeout\(e\)\) rollbackErr \?\?= e as Error;/, "transactionOn returns a timed-out waiter's connection to the pool");
  const removals = span(shared, "const removed = await deps.transaction(", "if (removed && removed.overtaken)", "the removals");
  assert.match(shared.slice(shared.indexOf("const removed = await deps.transaction("), shared.indexOf("if (removed && removed.overtaken)") + 60),
    /\}\)\.catch\(\(e: unknown\) => \{ if \(isLockTimeout\(e\)\) return "busy" as const; throw e; \}\);\s*if \(removed === "busy"\) return retry;/, "a busy removal step is not answered with the existing try-again");
  assert.ok(removals.length > 200, "vacuity: the removals were not found");

  // Vacuity: both files were read to their end.
  assert.match(patreon.trimEnd(), /\}$/);
  assert.ok(deletion.includes("export async function deleteAccount(") && deletion.trimEnd().length > 1000);
  assert.match(shared.trimEnd(), /\}$/);
});
