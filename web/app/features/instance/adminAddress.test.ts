// Every Admin Panel place, card and setting has an address that opens exactly it, made of an id
// that is written by hand (never a title or a position), so the later regroup can move a card
// without breaking a link made today. The old /admin/<section>?sub=<sub> links still land.
// Run: node --test app/features/instance/adminAddress.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import { ADMIN_SECTIONS, SUBS, KEY_GROUPS, adminRail, adminItemFor, adminHref, adminAtHref, type PluginPlace } from "./adminLayout.ts";
import { resolveAdminAddress, allAddresses, legacyAddress, isAddress } from "./adminAddress.ts";
import { stripComments } from "../../lib/sourceText.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// The owner plugin's places as it registers them (app/(owner)/admin.ts), so a plugin key that
// clashes with a product address turns this red too.
const PLUGIN: PluginPlace[] = [{ section: "ai", key: "behavior", label: "Bot behavior", after: "bot" }, { section: "ai", key: "scoring", label: "Scoring" }];

/** What a pasted link names: the `at` of /admin?at=…, read the way the page reads it. */
function atOf(href: string): string | null {
  const u = new URL(href, "https://site.invalid");
  return u.pathname === "/admin" ? u.searchParams.get("at") : null;
}

test("every place, card and setting has its own address: present, unique, the right shape, and a place's or card's never looks like a key", () => {
  const rail = adminRail(PLUGIN);
  for (const it of rail) assert.ok(it.address, `${it.id} has no address`);
  for (const g of KEY_GROUPS) assert.ok(g.id, `the card ${g.title} (${g.section}/${g.sub}) has no id`);
  const ids = [...rail.map((x) => x.address), ...KEY_GROUPS.map((g) => g.id)];
  assert.ok(ids.length >= 70, `vacuity: only ${ids.length} places and cards read`);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  assert.deepEqual(dup, [], "two places or cards share an address");
  const keys = new Set(INSTANCE_KEYS.map((e) => e.key));
  for (const id of ids) {
    assert.ok(isAddress(id), `${id} is not an address`);
    // A setting's address is its key (it has dots); a place's or card's never does, so neither can
    // shadow a key.
    assert.ok(!id.includes(".") && !keys.has(id), `${id} reads as a setting key`);
    assert.match(id, /^[a-z0-9-]+$/, `${id}: lower case, digits and dashes`);
  }
});

test("a card's id is written by hand on its entry, never made from its title or its place", () => {
  const src = stripComments(readFileSync(join(here, "adminLayout.ts"), "utf8"));
  const block = src.slice(src.indexOf("export const KEY_GROUPS"), src.indexOf("];", src.indexOf("export const KEY_GROUPS")));
  const literal = block.match(/\{ id: "[a-z0-9-]+", section: "/g) ?? [];
  assert.equal(literal.length, KEY_GROUPS.length, "every KEY_GROUPS entry starts with a literal id");
  // Nothing computes an id: no template, no slug of the title.
  assert.doesNotMatch(block, /\bid: (?!"|string\b)/);
  // The same for every place.
  const subs = src.slice(src.indexOf("const AI_SUBS"), src.indexOf("const SECTION_PLACE_ID"));
  const placeIds = subs.match(/\{ key: "[a-z]+", id: "[a-z0-9-]+", label: "/g) ?? [];
  const productPlaces = ADMIN_SECTIONS.reduce((n, s) => n + SUBS[s.key].length, 0);
  assert.equal(placeIds.length, productPlaces, "every place entry has a literal id beside its key");
  assert.doesNotMatch(subs, /\bid: (?!"|string\b)/);
  // No id equals its card's title made into a slug for every card (a sign of derivation).
  const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  assert.ok(KEY_GROUPS.filter((g) => g.id !== slug(g.title)).length > KEY_GROUPS.length / 2, "ids track titles");
  // Vacuity: the layout was read to its end.
  assert.match(src, /export function serviceName\(pkg: string\): string \{\n {2}return SERVICE_NAME\[pkg\] \?\? pkg;\n\}\n$/);
});

test("every address round-trips: its link opens exactly that place, card or setting", () => {
  const rail = adminRail(PLUGIN);
  const all = allAddresses(rail);
  assert.ok(all.length >= 200, `vacuity: only ${all.length} addresses`);
  let places = 0; let cards = 0; let keys = 0;
  for (const at of all) {
    const back = atOf(adminAtHref(at));
    assert.equal(back, at, `${at} does not survive its own link`);
    const t = resolveAdminAddress(back!, rail);
    assert.ok(t, `${at} opens nothing`);
    if (rail.some((x) => x.address === at)) { places++; assert.equal(t.item.address, at); assert.equal(t.card, null); }
    else if (KEY_GROUPS.some((g) => g.id === at)) {
      cards++;
      const g = KEY_GROUPS.find((x) => x.id === at)!;
      assert.equal(t.card?.id, at);
      assert.deepEqual([t.item.section, t.item.sub], [g.section, g.sub], `${at} opens on its card's place`);
    } else {
      keys++;
      assert.equal(t.key, at);
      assert.ok(t.card?.keys.includes(at), `${at} marks a card that holds it`);
      assert.deepEqual([t.item.section, t.item.sub], [t.card!.section, t.card!.sub]);
    }
  }
  assert.equal(cards, KEY_GROUPS.length, "every card is an address");
  assert.equal(places, rail.length, "every place is an address");
  assert.ok(keys >= 150, `only ${keys} settings`);
});

test("the place's link is its address: the address bar and the pop-out carry ids, not positions", () => {
  const rail = adminRail(PLUGIN);
  for (const it of rail) assert.equal(atOf(adminHref(it)), it.address, it.id);
  assert.equal(adminHref(adminItemFor(rail, "utility", "timer")), "/admin?at=timer");
  // A place named only by section and sub resolves through the product rail.
  assert.equal(adminHref({ section: "doctor", sub: null }), "/admin?at=doctor");
  // A plugin place the product rail does not know keeps the old form, which still opens it.
  assert.equal(adminHref({ section: "ai", sub: "behavior" }), "/admin/ai?sub=behavior");
});

test("old /admin/<section>?sub=<sub> addresses still land on their place", () => {
  const rail = adminRail(PLUGIN);
  for (const it of rail) {
    assert.equal(adminItemFor(rail, it.section, it.sub).id, it.id, `/admin/${it.section}?sub=${it.sub}`);
    assert.equal(legacyAddress(rail, it.section, it.sub), it.address);
  }
  // An unknown sub opens the section's first place; the old Overlays place opens OBS.
  assert.equal(legacyAddress(rail, "utility", "overlays"), "obs");
  assert.equal(legacyAddress(rail, "site", null), "site-settings");
  // The section page still reads ?sub= and now also ?at=.
  const page = stripComments(readFileSync(join(here, "../../(main)/admin/[section]/page.tsx"), "utf8"));
  assert.match(page, /sub=\{typeof sub === "string" \? sub : undefined\}/);
  assert.match(page, /at=\{isAddress\(at\) \? at : undefined\}/);
});

test("an address opens only what this install shows, and never carries a value", () => {
  const rail = adminRail();
  // A key this install does not have, and an owner-only card without the owner plugin, open nothing.
  assert.equal(resolveAdminAddress("mail.smtp.host", rail, { installed: (k) => k !== "mail.smtp.host" }), null);
  assert.equal(resolveAdminAddress("mail", rail, { installed: (k) => !k.startsWith("mail.") }), null);
  assert.ok(resolveAdminAddress("mail", rail, { installed: (k) => k === "mail.from" }), "a card with one installed row opens");
  // A plugin place without the plugin is not there.
  assert.equal(resolveAdminAddress("behavior", rail), null);
  assert.ok(resolveAdminAddress("behavior", adminRail(PLUGIN)));
  // Junk is refused before anything is looked up.
  for (const bad of ["", " ", "a b", "<script>", "x".repeat(81), "../doctor", "mail?x=1", "-mail"]) {
    assert.equal(isAddress(bad), false, JSON.stringify(bad));
    assert.equal(resolveAdminAddress(bad, rail), null);
  }
  assert.equal(resolveAdminAddress("no-such-card", rail), null);
  // The address is the id alone: the link of a secret setting names the key and nothing else.
  assert.equal(adminAtHref("stripe.secretKey"), "/admin?at=stripe.secretKey");
});

test("a setting shown only while another holds a value says which one shows it", () => {
  const rail = adminRail();
  const t = resolveAdminAddress("backup.s3.region", rail);
  assert.equal(t?.card?.id, "backups");
  assert.deepEqual(t?.shownWhen && { key: t.shownWhen.key, is: t.shownWhen.is }, { key: "backup.target", is: ["s3"] });
  assert.equal(resolveAdminAddress("backup.target", rail)?.shownWhen, null);
  // A key edited on a page of its own opens that page.
  assert.equal(resolveAdminAddress("bot.name", rail)?.item.address, "bot");
  assert.equal(resolveAdminAddress("automod.enabled", rail)?.item.address, "automod");
});

// Task 101: Platforms › Discord folded into Site › Discord (one Discord place). Every old link opens
// the one place: its address, its old ?sub= form, and its card's address.
test("the folded Discord place: its old address, its old ?sub= link and its card all open Site › Discord", async () => {
  const { resolveAdminAddress } = await import("./adminAddress.ts");
  const { adminRail, adminItemFor, KEY_GROUPS } = await import("./adminLayout.ts");
  const rail = adminRail();
  assert.equal(rail.filter((x) => /discord/i.test(x.label)).length, 1, "one Discord place in the rail");
  assert.equal(resolveAdminAddress("discord-bridge", rail)?.item.id, "site/discord");
  assert.equal(adminItemFor(rail, "platforms", "discord").id, "site/discord");
  assert.equal(resolveAdminAddress("discord-bridge-settings", rail)?.item.id, "site/discord");
  assert.equal(KEY_GROUPS.find((g) => g.id === "discord-bridge-settings")?.section, "site");
  for (const k of ["discordBridge.usernameTemplate", "discordBridge.doorUrl"]) assert.equal(resolveAdminAddress(k, rail)?.item.id, "site/discord", k);
});
