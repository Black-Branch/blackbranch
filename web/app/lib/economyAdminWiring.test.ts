// The admin's points and store view (task 87) as wiring: the route checks the admin on the server
// before anything, the view writes nothing, reads no payment table, never orders people by money,
// and is a place of its own in the Admin Panel's Payments section.
// Run: node --test app/lib/economyAdminWiring.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "./sourceText.mjs";
import { adminRail } from "../features/instance/adminLayout.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => stripComments(readFileSync(join(here, "..", rel), "utf8"));
const route = read("api/admin/economy/route.ts");
const server = read("lib/economyAdminServer.ts");
const pure = read("lib/economyAdmin.ts");
const panel = read("features/instance/EconomyPanel.tsx");

test("the route answers GET only, and its first act is the admin check; a refusal is returned", () => {
  const handlers = [...route.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(handlers, ["GET"]);
  const body = route.slice(route.indexOf("export async function GET("));
  const first = body.slice(body.indexOf("{") + 1).trim().split("\n")[0]!;
  assert.match(first, /^const admin = await requireAdminResponse\(\);$/);
  assert.match(body, /if \(admin instanceof Response\) return admin;/);
  assert.ok(body.indexOf("requireAdminResponse") < body.indexOf("readHouseIds"), "nothing is read before the check");
});

const WRITE_SQL = /\b(INSERT\s+INTO|UPDATE\s+[\w.]+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|FOR\s+UPDATE)\b/i;

test("the write pattern sees a real write (vacuity)", () => {
  assert.match(read("lib/coinsServer.ts"), WRITE_SQL);
});

test("read-only: no write statement, no coin writer, no price or grant anywhere in the view", () => {
  for (const [name, src] of [["route", route], ["server", server], ["pure", pure], ["panel", panel]] as const) {
    assert.doesNotMatch(src, WRITE_SQL, `${name} holds a write statement`);
    assert.doesNotMatch(src, /coinsServer|creditCoins|debitCoins|refundCoins|storePricing|admin_adjust['"]?\s*,/, `${name} reaches a writer`);
    assert.doesNotMatch(src, /postJson|method:\s*"(POST|PUT|PATCH|DELETE)"/, `${name} sends a change`);
  }
});

test("never a person's payments: no payment table is read, and no order is by money", () => {
  for (const src of [route, server, pure]) {
    assert.doesNotMatch(src, /payment_events|support_events|donations|subscription|patreon|paypal|stripe/i);
  }
  // The only ORDER BY text is the whitelist: balance (points held now) or name.
  const order = server.slice(server.indexOf("const ORDER"), server.indexOf("};", server.indexOf("const ORDER")));
  assert.deepEqual([...order.matchAll(/"(\w+:\w+)":/g)].map((m) => m[1]), ["balance:desc", "balance:asc", "name:asc", "name:desc"]);
  assert.doesNotMatch(order, /purchase|bought|tip|spent/i);
  assert.match(server, /\$\{PEOPLE\} ORDER BY \$\{ORDER\[`\$\{bq\.sort\}:\$\{bq\.dir\}`\]\}/, "ORDER BY is only ever the whitelist");
});

test("balances come from the ledger, never a cached column", () => {
  assert.match(server, /SUM\(delta\)::bigint AS balance/);
  assert.doesNotMatch(server, /coin_wallets/);
});

test("the place: Payments → Points and store, between Payment history and Connections, at its own address", () => {
  const pay = adminRail().filter((x) => x.section === "payments");
  assert.deepEqual(pay.map((x) => [x.sub, x.label, x.address]), [
    ["history", "Payment history", "payment-history"],
    ["economy", "Points and store", "points-economy"],
    ["connections", "Connections", "payment-connections"],
  ]);
  const admin = read("features/instance/AdminPanel.tsx");
  assert.match(admin, /if \(section === "payments" && sub === "economy"\) return <EconomyPanel \/>;/);
  // vacuity: the panel reads the one route, all three parts.
  for (const part of ["totals", "balances", "store"]) assert.match(panel, new RegExp(`part[=:][^\\n]*${part}`));
});
