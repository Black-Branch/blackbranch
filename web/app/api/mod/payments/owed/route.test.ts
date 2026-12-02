// Task 108: the owed box's two actions on a refused credit — admin only, through the one ledger module.
// What each action does is run against a real database in app/lib/ledgerCreditsOwedActions.db.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../../../lib/testSource.ts";

const raw = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const src = stripComments(raw);

test("gated by requireAdmin() first, the payments route's own guard", () => {
  assert.match(src, /import \{ requireAdmin \} from "@\/app\/lib\/admin"/);
  const gateAt = src.indexOf("const admin = await requireAdmin();");
  assert.ok(gateAt >= 0 && gateAt < src.indexOf("req.json()"), "the gate comes before the body is read");
  assert.match(src.slice(gateAt, gateAt + 200), /if \(!admin\) return new Response\([\s\S]*403/);
  assert.ok(!src.includes("admin instanceof Response"), "requireAdmin() returns string | null");
});

test("two actions only, each the ledger's own; settled by the signed-in admin; a lost race is a 409", () => {
  assert.match(src, /action !== "resend" && action !== "settle"/);
  assert.match(src, /action === "resend" \? await ledgerCredits\.resend\(spendId\) : await ledgerCredits\.settleByHand\(spendId, admin\)/);
  assert.match(src, /Response\.json\(r, \{ status: r\.ok \? 200 : 409 \}\);\s*\}\s*$/, "read to its end");
});
