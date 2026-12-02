// Home's Highlights loader (homeHighlights.ts) over a fake query: what it asks for and what it
// keeps. What the SQL does against real rows is homeHighlights.db.test.ts.
// Run: node --test app/lib/homeHighlights.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHighlights, createHighlightsCache, HIGHLIGHTS_TTL_MS } from "./homeHighlights.ts";

// ── the Highlights' own short read (never the 60 s Home body) ─────────────────────────────
type Read = { rows: string[]; resolve: () => void };
function world(ttlMs = 5_000) {
  let t = 0;
  let table = ["a pinned line"];
  const reads: Read[] = [];
  const cache = createHighlightsCache(() => new Promise<string[]>((resolve) => {
    const snapshot = [...table];
    reads.push({ rows: snapshot, resolve: () => resolve(snapshot) });
  }), ttlMs, () => t);
  return {
    cache, reads,
    takeDown: () => { table = []; cache.drop(); },
    tick: (ms: number) => { t += ms; },
    settleAll: () => reads.forEach((r) => r.resolve()),
  };
}

test("the read is shared and reused within its few seconds; past them it is read again", async () => {
  const w = world();
  const a = w.cache.get(), b = w.cache.get();
  assert.equal(w.reads.length, 1, "one read for two askers");
  w.settleAll();
  assert.deepEqual(await a, ["a pinned line"]);
  assert.deepEqual(await b, ["a pinned line"]);
  await w.cache.get();
  assert.equal(w.reads.length, 1, "reused");
  w.tick(5_001);
  void w.cache.get();
  assert.equal(w.reads.length, 2, "stale: read again");
  assert.ok(HIGHLIGHTS_TTL_MS <= 5_000, "the bound a take-down outside web waits at most");
});

test("a take-down followed by an immediate Home read shows no such line", async () => {
  const w = world();
  const first = w.cache.get(); w.settleAll(); await first;
  w.takeDown();
  const after = w.cache.get(); w.settleAll();
  assert.deepEqual(await after, [], "the next read is a fresh one");
});

test("retry: a read already running when the line is taken down is never remembered, nor handed to the next asker", async () => {
  const w = world();
  const racing = w.cache.get();          // started before the take-down: it may hold the line
  w.takeDown();
  const next = w.cache.get();            // asked after it
  assert.equal(w.reads.length, 2, "the asker after the take-down gets its own read");
  w.settleAll();
  assert.deepEqual(await racing, ["a pinned line"], "the old asker gets what it asked for…");
  assert.deepEqual(await next, [], "…the new one does not");
  assert.deepEqual(await w.cache.get(), [], "and the racing answer was not kept");
  assert.equal(w.reads.length, 2);
});

const run = async (rows: unknown[]) => {
  const seen: { sql: string; params: unknown[] }[] = [];
  const out = await loadHighlights(async (sql, params) => { seen.push({ sql, params }); return { rows }; }, 8);
  return { out, sql: seen[0]!.sql.replace(/\s+/g, " "), params: seen[0]!.params };
};

test("asks for the newest pins whose message is still visible, never a pinned event card (no money on Home), each message once", async () => {
  const { sql, params } = await run([]);
  assert.match(sql, /FROM site\.pinned_messages p/);
  assert.match(sql, /m\.event_kind IS NULL AND NOT m\.is_deleted/, "a site line: not an event card, not deleted");
  assert.match(sql, /cl\.platform = p\.platform AND NOT cl\.is_deleted AND cl\.user_id <> '\(erased\)'/, "a platform line: its own row, not deleted, not an erased person's");
  assert.match(sql, /DISTINCT ON \(p\.platform, p\.message_id\)/, "a message pinned twice shows once");
  assert.match(sql, /ORDER BY h\.created_at DESC LIMIT \$1/);
  assert.match(sql, /p\.platform IN \('native'\)/, "the site's own platform through the one helper");
  assert.deepEqual(params, [8]);
});

test("a message with a pin taken down — or ended with no record of how (before v186) — is left out: fails closed", async () => {
  const { sql } = await run([]);
  assert.match(sql, /AND NOT EXISTS \( SELECT 1 FROM site\.pinned_messages x WHERE x\.platform = p\.platform AND x\.message_id = p\.message_id AND NOT x\.active AND \(x\.ended_by IS NULL OR x\.ended_by NOT IN \('replaced', 'expired'\)\)\)/);
  assert.doesNotMatch(sql, /interval|unpinned_at/, "never inferred from timing");
});

test("rows become highlights carrying only the pin's snapshot (no account or canonical id); an empty pinned text is dropped", async () => {
  const { out } = await run([
    { id: "7", platform: "twitch", username: "ana", message: "what a line", emotes: { Kappa: "https://e/1" }, created_at: "2026-11-10T21:44:41.000Z", user_id: "abc123def456" },
    { id: "6", platform: "native", username: "Deleted account", message: "", emotes: null, created_at: new Date("2026-11-09T00:00:00Z") },
  ]);
  assert.deepEqual(out, [{ id: 7, platform: "twitch", name: "ana", text: "what a line", emotes: { Kappa: "https://e/1" }, ts: Date.parse("2026-11-10T21:44:41.000Z") }]);
});
