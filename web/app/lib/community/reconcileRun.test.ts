// Asking for a reconciler run (reconcileRun.ts): the bundle's host first, else the operator's own
// runner folder (COMMUNITY_RUN_DIR), else a refusal. Run: env -u DATABASE_URL node --test app/lib/community/reconcileRun.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askRun, canAskRun, runFolder } from "./reconcileRun.ts";

const noHost = { available: () => false, request: async () => ({ ok: false as const, error: "no host" }) };

test("runner_folder: with no host, an apply and a report each drop their one empty file; nothing else travels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-runs-"));
  try {
    const env = { COMMUNITY_RUN_DIR: dir };
    const a = await askRun("apply", env, noHost);
    assert.equal(a.ok, true);
    assert.ok(a.ok && Date.parse(a.requestedAt) <= Date.now());
    assert.equal((await askRun("report", env, noHost)).ok, true);
    assert.deepEqual(readdirSync(dir).sort(), ["apply.req", "report.req"]);
    // Retry: asking again while the runner has not taken it yet is the same one request.
    assert.equal((await askRun("apply", env, noHost)).ok, true);
    assert.deepEqual(readdirSync(dir).sort(), ["apply.req", "report.req"]);
    assert.equal(runFolder(env), dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the bundle's host comes first; with neither, a refusal and no file anywhere", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-runs-"));
  try {
    const asked: string[] = [];
    const host = { available: () => true, request: async (v: string) => { asked.push(v); return { ok: true as const, requestedAt: "2026-11-10T00:00:00Z" }; } };
    await askRun("apply", { COMMUNITY_RUN_DIR: dir }, host as never);
    await askRun("report", { COMMUNITY_RUN_DIR: dir }, host as never);
    assert.deepEqual(asked, ["community-reconcile", "community-report"]);
    assert.deepEqual(readdirSync(dir), [], "the host was asked, not the folder");
    for (const env of [{}, { COMMUNITY_RUN_DIR: "relative/dir" }, { COMMUNITY_RUN_DIR: join(dir, "missing") }]) {
      const r = await askRun("apply", env, noHost);
      assert.equal(r.ok, false);
      assert.equal(runFolder(env), null);
    }
    const file = join(dir, "a-file"); writeFileSync(file, "");
    assert.equal(runFolder({ COMMUNITY_RUN_DIR: file }), null, "a file is not a folder");
    assert.equal(canAskRun({ COMMUNITY_RUN_DIR: dir }), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
