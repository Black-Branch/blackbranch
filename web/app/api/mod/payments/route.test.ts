import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../../lib/testSource.ts";

const raw = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const src = stripComments(raw);

test("route.ts is whole", () => { assert.ok(raw.trimEnd().endsWith("}")); });

test("gated by requireAdmin(), the mod/setmod/route.ts idiom", () => {
  assert.match(src, /import \{ requireAdmin \} from "@\/app\/lib\/admin"/);
  const gateAt = src.indexOf("const admin = await requireAdmin();");
  assert.ok(gateAt >= 0);
  assert.match(src.slice(gateAt, gateAt + 200), /if \(!admin\) return new Response\([\s\S]*403/);
});

test("must NOT use instanceof Response — requireAdmin() never returns a Response", () => {
  assert.ok(!src.includes("admin instanceof Response"),
    "requireAdmin() returns string | null, not string | Response — this check never fires and the route runs unauthenticated");
});

test("no payer name — the WHO column is site.users.display_name, joined", () => {
  assert.match(src, /SELECT pe\.\*, u\.display_name/);
});

// Task 96: a recorded payment whose support-ledger credit is still owed is SHOWN, whatever the filters.
test("the reply carries the owed credits, read through the one ledger module", () => {
  assert.match(src, /import \{ ledgerCredits \} from "@\/app\/lib\/ledgerCredits";/);
  assert.match(src, /const \[problems, received, totals, owed, settled, unmatched\] = await Promise\.all\(\[[\s\S]*ledgerCredits\.listOwed\(\),\s*wantSettled \? ledgerCredits\.listSettled\(\{ before, limit \}\) : null,\s*listUnmatchedPayments\(\),\s*\]\);/);
  assert.match(src, /\s{4}owed,\n\s{4}unmatched,\n\s{4}last30:/);
});

// Task 108: a refused credit settled by hand stays in the history, among the site's own rows.
test("settled-by-hand credits join the problems, for the site's own source and the All or settled view only", () => {
  assert.match(src, /const wantSettled = \(!outcome \|\| outcome === "settled"\) && \(!source \|\| source === "site"\);/);
  assert.match(src, /\[\.\.\.\(problems\?\.rows \?\? \[\]\)\.map\(problemRow\), \.\.\.\(settled \?\? \[\]\)\.map\(settledRow\)\]/);
});

test("received payments come from the support ledger, problems from payment_events", () => {
  assert.match(src, /FROM stream\.support_events se/);
  assert.match(src, /FROM site\.payment_events pe/);
  assert.match(src, /mergePayments\(/);
  assert.match(src, /last30: t \? \{ count: Number\(t\.n\), cents: Math\.round\(Number\(t\.usd \?\? 0\) \* 100\) \} : null,\s*\}\);\s*\}\s*$/, "read to its end");
});
