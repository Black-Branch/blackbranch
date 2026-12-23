// The writer invariant of subscription sources (decision D2, spec §4.2, §6, §13.1), held over the
// whole web tree:
//   1. the transition function (state.ts) is imported by exactly an allowlist of files, each a
//      provider-verified path — the Stripe reconciler (S1) and the PayPal adapter (S3), whose
//      writing entry points are reached only from the PayPal webhook after its signature check
//      and from its own re-check; the viewer's PayPal routes reach only the functions that write
//      an intent or nothing;
//   2. no other file writes site.subscription_records — except account deletion's DELETE of the
//      records of services the site does not bill (the person's data going, not a transition);
//   3. every SQL reader of the table outside the writer, the viewer's own listing and deletion's
//      "still bills" goes through the one fragment, entitledRecordsSql — and the readers S1 moved
//      no longer read entitlement from the legacy row.
// The subscriptionSync.ts "2b" pin (subStatusWiring.test.ts) still holds that the Stripe
// reconciler's only importer is the webhook route.
//
// Each tree scan ends in a deepEqual against the exact expected set (a positive assertion: a short
// read or a missed file changes the set and fails). The two negative scans of single files are
// anchored on the END of the file they read.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../testSource.ts";

const web = join(import.meta.dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(web, p), "utf8");

/** Every non-test source file under app/ and lib/, as web-relative paths. */
function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(web, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== "node_modules") walk(rel); continue; }
      if (!/\.(ts|tsx|mjs|js)$/.test(e.name) || /\.test\.(ts|tsx|mjs|js)$/.test(e.name)) continue;
      out.push(rel);
    }
  };
  walk("app");
  walk("lib");
  return out;
}

const ALL = sources();

test("the scan read the tree (vacuity)", () => {
  assert.ok(ALL.length > 300, `only ${ALL.length} source files found`);
  assert.ok(ALL.includes("app/lib/subscriptions/state.ts") && ALL.includes("app/api/billing/webhook/route.ts"));
});

test("1: the transition function is imported only by provider-verified paths (the allowlist)", () => {
  const importers = ALL.filter((f) => f !== "app/lib/subscriptions/state.ts"
    && /["'][^"']*subscriptions\/state(\.ts)?["']|["']\.\/state(\.ts)?["']/.test(stripComments(read(f)))
    && (f.startsWith("app/lib/subscriptions/") || /subscriptions\/state/.test(stripComments(read(f)))));
  // S2 adds its drain and link callback here, each with the provider check that guards it.
  assert.deepEqual(importers.sort(), ["app/lib/subscriptionSync.ts", "app/lib/subscriptions/patreon.ts", "app/lib/subscriptions/paypal.ts", "app/lib/subscriptions/platformSubs.ts"]);
  // …and that importer runs only behind Stripe's signature check: the route verifies before it keeps
  // (the money hold, task 79) or applies the switch (stripeWebhookApply.ts — subStatusWiring.test.ts
  // pins its importers).
  const route = stripComments(read("app/api/billing/webhook/route.ts"));
  assert.ok(route.indexOf("stripe.webhooks.constructEvent(raw, sig, secret)") > 0);
  assert.ok(route.indexOf("stripe.webhooks.constructEvent(raw, sig, secret)") < route.indexOf("await applyStripeEvent(event)"), "the reconciler runs only after verification");
});

test("1 (S3): the PayPal adapter writes only from the verified webhook and its re-check; the viewer's routes cannot reach a write", () => {
  const raw = read("app/lib/subscriptions/paypal.ts");
  assert.match(raw, /setInterval\(run, RECHECK_EVERY_MS\);\s*\}\s*$/, "END of paypal.ts not read");
  const s = stripComments(raw);
  // writeTransition is called in ONE place, observe(); observe is reached from the webhook
  // handlers and the re-check only — never from offer, startSubscribe or cancel.
  assert.equal([...s.matchAll(/\bwriteTransition\(/g)].length, 1);
  const at = (name: string) => s.search(new RegExp(`async function ${name}[(<]`));
  const body = (name: string, next: string) => s.slice(at(name), at(next));
  assert.match(body("observe", "onSubscriptionEvent"), /await writeTransition\(client, \{/);
  for (const [fn, next] of [["offer", "startSubscribe"], ["startSubscribe", "cancel"], ["cancel", "recheck"]] as const) {
    const b = body(fn, next);
    assert.ok(b.length > 200, `${fn} not found`);
    assert.doesNotMatch(b, /observe\(|writeTransition|recordSale|site\.subscription_records\s+SET|INSERT INTO site\.subscription_records/, `${fn} must never write a record`);
  }
  // The viewer's routes import only the viewer's functions.
  for (const f of ["app/api/billing/paypal/subscription/route.ts", "app/api/billing/paypal/subscription/cancel/route.ts"]) {
    const r = stripComments(read(f));
    const names = [...r.matchAll(/import \{([^}]*)\} from "@\/app\/lib\/subscriptions\/paypal"/g)].flatMap((m) => m[1]!.split(",").map((x) => x.trim()).filter(Boolean));
    assert.ok(names.length > 0, `${f} imports nothing from the adapter`);
    for (const n of names) assert.ok(["paypalSubscriptionOffer", "startPaypalSubscription", "cancelPaypalSubscriptions"].includes(n), `${f} imports ${n}`);
  }
  // The webhook route dispatches to the adapter only after verify-webhook-signature said SUCCESS:
  // verify, then keep (the money hold, task 79) or apply; the switch is applyPaypalEvent, imported by
  // the route and by the money hold's replay in instrumentation.ts (lines the route kept after verifying).
  const hook = stripComments(read("app/api/billing/paypal/webhook/route.ts"));
  const verified = hook.indexOf("if (!verified)");
  assert.ok(verified > 0 && verified < hook.indexOf("keepMoneyEvent(") && hook.indexOf("keepMoneyEvent(") < hook.indexOf("await applyPaypalEvent(event)"));
  const apply = stripComments(read("app/lib/paypalWebhookApply.ts"));
  for (const h of ["onPaypalSubscriptionEvent(event)", "onPaypalSaleCompleted(event)", "onPaypalSaleRefunded(event)", "onPaypalSaleReversed(event)", "onPaypalSaleDisputeResolved(event)"]) {
    assert.ok(apply.indexOf(h) > apply.indexOf("switch (event.event_type)") && apply.indexOf("switch (event.event_type)") > 0, `${h} must be inside the verified switch`);
  }
  const importers = ALL.filter((f) => /["'][^"']*\/paypalWebhookApply(\.ts)?["']/.test(stripComments(read(f))));
  assert.deepEqual(importers, ["app/api/billing/paypal/webhook/route.ts"]);
  assert.match(stripComments(read("instrumentation.ts")), /paypal: \(\{ raw \}\) => applyPaypalEvent\(JSON\.parse\(String\(raw\)\)\),/);
});

test("1 (task 71): the Patreon adapter writes only what Patreon says, read by the creator's token; the viewer's routes reach only link, unlink, check and status", () => {
  const raw = read("app/lib/subscriptions/patreon.ts");
  assert.match(raw, /setInterval\(\(\) => \{ void loop\.tick\(\)[^\n]*\}, DRAIN_EVERY_MS\);\s*\}\s*$/, "END of patreon.ts not read");
  const s = stripComments(raw);
  // writeTransition in ONE place, observe(), after a Patreon read (or a page read by the sweep);
  // releaseRecords in ONE place, unlink().
  assert.equal([...s.matchAll(/\bwriteTransition\(/g)].length, 1);
  assert.equal([...s.matchAll(/\breleaseRecords\(/g)].length, 1);
  const at = (name: string) => s.search(new RegExp(`async function ${name}\\(`));
  const observe = s.slice(at("observe"), at("link"));
  assert.ok(observe.indexOf("await api.getMember(memberId, ctx.lane)") > 0);
  assert.ok(observe.indexOf("await api.getMember(memberId, ctx.lane)") < observe.indexOf("writeTransition("), "the member is read before it is written");
  assert.ok(observe.indexOf("member.campaignId !== await api.campaignId()") < observe.indexOf("writeTransition("), "another campaign's member is refused first");
  // Unlink: ONE durable intent. Under the Patreon user's lock, in the step that writes the mark, the
  // mark is read and — only when there is none — what refuses is asked (round 13: never from a read
  // outside that lock); then the link is marked (its mark is this unlink's token), then the stream side
  // (a failure leaves the intent), then the link row (only while it still carries this mark) and the records go.
  assert.match(s.slice(at("unlink"), at("eachPage")),
    /link:patreon:\$\{userId\}[\s\S]*const decided = await busyAs\(locked\([\s\S]*SELECT unlinking_at IS NOT NULL AS m FROM site\.subscription_accounts[\s\S]*if \(!accepted\) \{\s*const refusal = await deps\.unlinkRefusal\?\.\(matrixId, \(sql, params\) => c\.query\(sql, params\)[\s\S]*SET unlinking_at = COALESCE\(unlinking_at, clock_timestamp\(\)\)[\s\S]*await deps\.unlinkStream\(matrixId, marked\);\s*if \(!stream\.ok\) \{[\s\S]*DELETE FROM site\.subscription_accounts WHERE provider = 'patreon' AND matrix_id = \$1 AND unlinking_at = \$2::timestamptz[\s\S]*releaseRecords\(c, matrixId, "patreon"/);
  // …and nothing asks the refusal, or reads the mark, before that locked step.
  const head = s.slice(at("unlink"), s.indexOf("const decided = await busyAs(locked("));
  assert.ok(head.length > 0 && !/unlinkRefusal|unlinking_at IS NOT NULL/.test(head), "Unlink decides from a read outside its lock again");
  // Nothing in it moves money.
  assert.doesNotMatch(s, /\/chat\/event|\/support\/|deliverChatEvent|broadcastChatEvent|support_events/);
  // The viewer's routes import only the viewer's functions.
  const allowed = new Set(["linkPatreon", "unlinkPatreon", "checkPatreon", "patreonStatusFor"]);
  for (const f of ["app/api/billing/patreon/route.ts", "app/api/billing/patreon/check/route.ts", "app/api/billing/patreon/callback/route.ts"]) {
    const r = stripComments(read(f));
    const names = [...r.matchAll(/import \{([^}]*)\} from "@\/app\/lib\/subscriptions\/patreon"/g)].flatMap((m) => m[1]!.split(",").map((x) => x.trim()).filter(Boolean));
    assert.ok(names.length > 0, `${f} imports nothing from the adapter`);
    for (const n of names) assert.ok(allowed.has(n), `${f} imports ${n}`);
  }
  // The callback links only through finishLink, which checks the state and the session first.
  const fin = stripComments(read("app/lib/patreonLink.ts"));
  const body = fin.slice(fin.indexOf("export async function finishLink("), fin.indexOf("export function redirectFor("));
  assert.ok(body.indexOf("st.state !== a.query.state") > 0 && body.indexOf("st.matrixId !== a.sessionUser") > 0);
  assert.ok(body.indexOf("st.matrixId !== a.sessionUser") < body.indexOf("exchangeCode("), "the session is checked before Patreon is asked");
  assert.ok(body.indexOf("exchangeCode(") < body.indexOf("a.link("));
});

test("1 (platform subs): who may reach the Twitch, Kick and YouTube adapter, and with what", () => {
  // What it writes, and only for a linked person under their lock, is platformSubs.test.ts's; the
  // signature check in front of Kick's events is the webhook route.test.ts's. Here: no other file
  // reaches a write, and a viewer's own request reaches only the read of their own link or its removal.
  const importsOf = (f: string) => [...stripComments(read(f)).matchAll(/import \{([^}]*)\} from "@\/app\/lib\/subscriptions\/platformSubs"/g)].flatMap((m) => m[1]!.split(",").map((x) => x.trim()).filter(Boolean));
  const users = ALL.filter((f) => /["'][^"']*\/platformSubs(\.ts)?["']/.test(stripComments(read(f))));
  assert.deepEqual(Object.fromEntries(users.sort().map((f) => [f, importsOf(f)])), {
    "app/api/account-links/route.ts": ["afterPlatformUnlink", "releasePlatformRecords"],
    "app/api/admin/tiers/route.ts": ["kickEventsMissing"],
    "app/api/auth/link/[platform]/callback/route.ts": ["onPlatformLinked"],
    "app/api/billing/kick/webhook/route.ts": ["onKickSubscription"],
    "app/lib/signinPrelinkServer.ts": ["onPlatformLinked"],
  });
});

test("2: nothing but the transition function writes site.subscription_records (deletion's DELETE excepted)", () => {
  const writers: Record<string, string[]> = {};
  for (const f of ALL) {
    const s = stripComments(read(f));
    const kinds = [...s.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+site\.subscription_records\b/g)].map((m) => m[1]!);
    if (kinds.length) writers[f] = kinds;
  }
  assert.deepEqual(writers, {
    "app/lib/subscriptions/state.ts": ["INSERT INTO", "DELETE FROM"],
    "app/lib/accountDeletion.ts": ["DELETE FROM"],
  });
  // The INSERT is inside writeTransition, the one writer.
  const state = read("app/lib/subscriptions/state.ts");
  assert.match(state, /export const applyTransition = bound\.applyTransition;\s*$/, "END of state.ts not read");
  const s = stripComments(state);
  const fn = s.slice(s.indexOf("export async function writeTransition("), s.indexOf("export function createSubscriptionState("));
  assert.match(fn, /INSERT INTO site\.subscription_records/, "the INSERT moved out of writeTransition");
  // The DELETE is releaseRecords' (a viewer's own unlink: removes access only), and never touches a
  // billed provider's payment records.
  const rel = s.slice(s.indexOf("export async function releaseRecords("), s.indexOf("export async function heldRecordIds("));
  assert.match(rel, /if \(BILLED_PROVIDERS\.includes\(provider\)\) throw/);
  assert.match(rel, /DELETE FROM site\.subscription_records WHERE matrix_id = \$1 AND provider = \$2 AND provider <> ALL\(\$3::text\[\]\)`,\s*\[viewer, provider, BILLED_PROVIDERS\]/);
  assert.equal([...s.matchAll(/DELETE FROM site\.subscription_records/g)].length, 1);
  // Deletion removes only the records of services the site does not bill.
  const del = stripComments(read("app/lib/accountDeletion.ts"));
  assert.match(del, /DELETE FROM site\.subscription_records WHERE matrix_id = \$1 AND provider <> ALL\(\$2::text\[\]\)`, \[matrixId, BILLED_PROVIDERS\]/);
});

test("3: every SQL reader of the records uses the one fragment; the moved readers left the legacy row", () => {
  const readers = ALL.filter((f) => /\bsubscription_records\b/.test(stripComments(read(f)))).sort();
  assert.deepEqual(readers, [
    "app/lib/accountDeletion.ts",              // the erase (writer test above)
    "app/lib/billingServer.ts",                // the badge re-point — through entitledRecordsSql
    "app/lib/subscriptionSync.ts",            // an unmatched invoice's payment row names its unclaimed record by key — never entitlement
    "app/lib/subscriptions/entitlement.ts",    // the fragment's home, the viewer's own listing, still-bills
    "app/lib/subscriptions/patreon.ts",        // the Patreon adapter: records by key, the viewer's own; entitlement through the fragment
    "app/lib/subscriptions/paypal.ts",         // the PayPal adapter: records by key, same-service, re-check pick — never entitlement
    "app/lib/subscriptions/platformSubs.ts",   // the Twitch, Kick and YouTube adapter: records by key and by provider — never entitlement
    "app/lib/subscriptions/state.ts",          // the writer
    "app/lib/tierGuard.ts",                    // who holds a tier at all (a tier held cannot be deleted) — never entitlement
    "app/lib/unmatchedPayments.ts",           // the owner's list of payments on unclaimed records — never entitlement
  ]);
  // "Already subscribed elsewhere" is about HOLDING a subscription (a card trial counts), so it reads
  // the fragment's base, and the fragment is that base plus the trial rule — one definition of "live".
  const elsewhere = stripComments(read("app/lib/subscriptions/entitlement.ts"));
  assert.match(elsewhere.slice(elsewhere.indexOf("export async function subscribedElsewhere(")), /^[\s\S]*?\$\{subscribedRecordsSql\("r", "\$2"\)\}/);
  // Both are built from the same live-record base (one definition of "live").
  assert.match(elsewhere.slice(elsewhere.indexOf("function subscribedRecordsSql(")), /^[\s\S]*?return `\(\$\{liveRecordSql\(alias, sourcesParam\)\}/);
  assert.match(elsewhere.slice(elsewhere.indexOf("export function entitledRecordsSql(")), /^[\s\S]*?return `\(\$\{liveRecordSql\(alias, sourcesParam\)\}\s+AND \(\(\$\{alias\}\.provider_status <> 'trialing'/);
  const ent = stripComments(read("app/lib/subscriptions/entitlement.ts"));
  for (const name of ["ENTITLED_VIEWERS_SQL", "VIEWER_TIERS_SQL"]) {
    const at = ent.indexOf(`export const ${name} =`);
    assert.ok(at > 0, `${name} is gone`);
    assert.match(ent.slice(at, ent.indexOf(";", at)), /entitledRecordsSql\("r", "\$\d"\)/, `${name} must be built from the fragment`);
  }
  assert.match(ent.slice(ent.indexOf("export function viewerEntitledSql(")), /^[\s\S]*?entitledRecordsSql\("r", sourcesParam\)/);
  assert.match(stripComments(read("app/lib/billingServer.ts")), /FROM site\.subscription_records r\s+WHERE \$\{entitledRecordsSql\("r", "\$2"\)\}/);

  // Each moved reader imports the fragment's module and reads entitlement from it.
  const moved: [string, RegExp][] = [
    ["app/lib/entitlements.ts", /ARRAY\(\$\{VIEWER_TIERS_SQL\}\)/],
    ["app/lib/badgeCache.ts", /pool\.query<SubRow>\(ENTITLED_VIEWERS_SQL, \[subscriptionSources\(\)\]\)/],
    ["app/lib/billingServer.ts", /\[newBadgeId, subscriptionSources\(\), tiersWithPerk\("badge"\)/],
    ["app/api/badges/equip/route.ts", /\$\{viewerEntitledSql\("\$1", "\$3"\)\}[\s\S]*\[matrixId, badgeId \?\? 0, subscriptionSources\(\)\]/],
    ["app/api/me/route.ts", /listViewerSubscriptions\(pool, session\.user\.id\)/],
    ["app/lib/accountDeletion.ts", /stillBills\(pool, matrixId\)/],
    // Moved in S3 (owner review D): community recipients and the gift clock.
    ["app/lib/giftServer.ts", /columnEntitledSql\("u\.matrix_id", "\$5"\)[\s\S]*paidThroughSql\("\$3", "\$7"\)/],
  ];
  for (const [f, re] of moved) {
    const s = stripComments(read(f));
    assert.match(s, /from "(?:\.\/|@\/app\/lib\/)subscriptions\/entitlement(?:\.ts)?"/, `${f} must import the fragment's module`);
    assert.match(s, re, `${f} no longer reads through the fragment`);
  }
  // Negative: the entitlement readers no longer read the legacy row (anchored on each file's end).
  for (const [f, tail] of [
    ["app/lib/entitlements.ts", /return fasterChat \? CHAT_RATE_SUB : CHAT_RATE_BASE;\s*\}\s*$/],
    ["app/lib/badgeCache.ts", /cache\.invalidate\(\);\s*\}\s*$/],
    ["app/api/badges/equip/route.ts", /return Response\.json\(\{ ok: true \}\);\s*\}\s*$/],
    ["app/lib/giftServer.ts", /setInterval\(\(\) => void run\(\), 60 \* 60 \* 1000\); \/\/ hourly\s*\}\s*$/],
  ] as const) {
    const raw = read(f);
    assert.match(raw, tail, `END of ${f} not read`);
    assert.doesNotMatch(stripComments(raw), /site\.subscriptions\b/, `${f} reads entitlement from the legacy row again`);
  }
  const del = read("app/lib/accountDeletion.ts");
  assert.match(del, /return \{ ok: true, matrix: "operator", counts \};\s*\}\s*$/, "END of accountDeletion.ts not read");
  assert.doesNotMatch(stripComments(del), /site\.subscriptions\b/, "deletion's block reads the legacy row again");
});
