// Every path that ends a chat pin records HOW it ended (v186 site.pinned_messages.ended_by), so
// Home's Highlights can leave out a pin a moderator took down (homeHighlights.ts). Source scan of
// every non-test file in web/app, web/lib, stream-api and stream-ingest: each UPDATE of
// site.pinned_messages that ends a pin (SET active = FALSE) also sets ended_by — and the list of
// enders is pinned, so a NEW ender is a red test until it says how it ends a pin.
// Run: node --test app/lib/pinEnders.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "./testSource.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const ROOTS = ["web/app", "web/lib", "stream-api", "stream-ingest"];
const SKIP = new Set(["node_modules", ".next", "owner"]);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.|\.generated\./.test(name)) yield p;
  }
}

const scanned: string[] = [];
const enders: Record<string, string[]> = {};
for (const root of ROOTS) {
  for (const f of files(join(REPO, root))) {
    scanned.push(f);
    const src = stripComments(readFileSync(f, "utf8"));
    for (const m of src.matchAll(/UPDATE site\.pinned_messages SET([\s\S]*?)(?:`|WHERE)/g)) {
      if (!/active\s*=\s*FALSE/.test(m[1]!)) continue;
      const how = /ended_by\s*=\s*(?:'(\w+)'|(CASE[\s\S]*?END))/.exec(m[1]!);
      (enders[relative(REPO, f)] ??= []).push(how ? (how[1] ?? "case") : "MISSING");
    }
  }
}

test("vacuity: the scan read the code that holds the enders", () => {
  assert.ok(scanned.length > 500, `scanned ${scanned.length} files`);
  assert.ok(scanned.some((f) => f.endsWith(join("api", "chat", "pin", "route.ts"))));
});

test("every path that ends a pin says how — the list is pinned, so a new ender must join it", () => {
  assert.deepEqual(enders, {
    "web/app/api/chat/pin/route.ts": ["expired", "takedown", "replaced", "takedown"], // auto-pin timer · source gone (GET) · new mod pin · Unpin (DELETE)
    "web/app/api/chat/vote/route.ts": ["replaced"], // the crowd auto-pin replacing the one up
    "web/app/lib/accountDeletion.ts": ["case"], // a pin still up → takedown; an ended one keeps its record
  });
});

// Every web path that takes a pin or its line down also drops Home's Highlights read
// (homeHighlightsServer.ts), so the next Home read never shows the line. A writer that cannot drop
// it itself (a pure module with its query handed in) names the server file that does.
const DROPPED_BY: Record<string, string> = {
  "web/app/lib/modPurge.ts": "web/app/lib/modPurgeServer.ts", // its deps.broadcast drops after stream-api flags the lines
  "web/app/lib/accountDeletion.ts": "web/app/api/me/delete-account/route.ts", // drops after deleteAccount
};
const TAKEDOWN = /UPDATE site\.pinned_messages SET active = FALSE|UPDATE site\.chat_messages SET is_deleted = true|is_deleted = true WHERE|\/chat\/delete`|\/chat\/purge`/;

test("every web path that takes a pin or its line down drops Home's Highlights — the list is pinned", () => {
  const writers = scanned.filter((f) => relative(REPO, f).startsWith("web/") && TAKEDOWN.test(stripComments(readFileSync(f, "utf8"))))
    .map((f) => relative(REPO, f)).sort();
  assert.deepEqual(writers, [
    "web/app/api/chat/pin/route.ts", "web/app/api/chat/vote/route.ts", "web/app/api/mod/delete/route.ts",
    "web/app/lib/accountDeletion.ts", "web/app/lib/modPurge.ts", "web/app/lib/modPurgeServer.ts", "web/app/lib/siteMessageDelete.ts",
  ]);
  for (const w of writers) {
    const by = DROPPED_BY[w] ?? w;
    assert.match(stripComments(readFileSync(join(REPO, by), "utf8")), /dropHomeHighlights\(\)/, `${w}: ${by} drops Home's Highlights`);
  }
});

test("the account-deletion ender: a pin still up is a takedown, one already ended keeps how it ended", () => {
  const src = stripComments(readFileSync(join(REPO, "web/app/lib/accountDeletion.ts"), "utf8"));
  assert.match(src, /ended_by = CASE WHEN active THEN 'takedown' ELSE ended_by END/);
});
