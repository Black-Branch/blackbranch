// The Admin Panel search knows what people type, not only the labels: each query the second seat
// measured on the throwaway pair (flows.json, 2026-11-11 — "password" landed on the top of Site,
// "logo", "who can join" and "text size" found nothing) is a test here, with the everyday words the
// brief names, small typos, and both spellings of colour. No result is a dead end.
// Run: node --test app/features/instance/adminFind.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { adminRail, placeWords, adminSearch, type PluginPlace } from "./adminLayout.ts";
import { adminFind } from "./adminFind.ts";
import { allAddresses, resolveAdminAddress } from "./adminAddress.ts";
import { EVERYDAY, OUTSIDE, normalize, wordMatch } from "./adminWords.ts";
import { searchModPlaces } from "../moderation/modLayout.ts";
import { stripComments } from "../../lib/sourceText.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PLUGIN: PluginPlace[] = [{ section: "ai", key: "behavior", label: "Bot behavior", after: "bot" }, { section: "ai", key: "scoring", label: "Scoring" }];
const rail = adminRail(PLUGIN);
const find = (q: string) => adminFind(q, rail, { extra: placeWords });
const top = (q: string, n = 3) => find(q).hits.slice(0, n).map((h) => h.address);

test("the measured flows: each query that failed or landed nowhere now names its setting", () => {
  // stripe → the Stripe card first.
  assert.equal(top("stripe")[0], "stripe");
  // password → the Mail card (password reset by mail), not the top of a 6.8-screen page.
  assert.ok(top("password").includes("mail"), `password → ${top("password")}`);
  assert.equal(top("password reset")[0], "mail");
  // discord → the Discord page.
  assert.ok(top("discord").includes("discord"), `discord → ${top("discord")}`);
  // backup → the Backups card first.
  assert.equal(top("backup")[0], "backups");
  // refund → Payment history first.
  assert.equal(top("refund")[0], "payment-history");
  // timer → the Timer place.
  assert.ok(top("timer", 2).includes("timer"), `timer → ${top("timer")}`);
  // logo → the site's Icon folder (the label never says "logo").
  assert.ok(top("logo").includes("site.iconSet"), `logo → ${top("logo")}`);
  // who can join → who may make an account here.
  assert.ok(top("who can join").includes("matrix.registration"), `who can join → ${top("who can join")}`);
  // text size → not an admin setting at all: the sentence says where it is.
  const ts = find("text size");
  assert.ok(ts.outside.some((s) => /profile card → Settings/.test(s)), "text size points out to the person's own Settings");
  assert.equal(ts.nothing, null, "an answer that points out is not a dead end");
  // ban → a mod's tool: the mod panel's own search finds Bans (the panel lists it under "In the mod panel").
  assert.ok(searchModPlaces("ban").some((p) => p.id === "bans"), "ban → the mod panel's Bans");
  // …and no admin result pretends to be it: "ban" is not the start of "banner".
  assert.deepEqual(find("ban").hits, []);
  assert.equal(top("logo")[0], "site.iconSet");
  assert.ok(!top("logo", 8).includes("doctor"), "logo is not a typo of logs");
});

test("the everyday words the brief names find their setting", () => {
  const cases: [string, string][] = [
    ["password", "mail"], ["logo", "site.iconSet"], ["colour", "support-bar"], ["email", "mail"],
    ["who can sign up", "matrix.registration"], ["refund", "payment-history"], ["Discord", "discord"],
    ["go live", "announcements"], ["money", "payment-history"], ["time zone", "site.timeZone"],
    ["mods", "moderators"], ["tts", "voice"], ["terms", "legal"], ["quiet hour", "updates.quietHour"],
    ["backups", "backups"], ["ko-fi", "donation-services"], ["subscription price", "stripe.supporterPriceId"],
  ];
  for (const [q, want] of cases) assert.ok(top(q, 5).includes(want), `${q} → ${top(q, 5).join(", ")} (wanted ${want})`);
});

test("colour and color, and small typos, find the same things", () => {
  assert.deepEqual(find("colour"), find("color"));
  assert.equal(normalize("Colour e-mail"), "color email");
  assert.ok(find("colour").outside.some((s) => /colors/.test(s)), "the chat's colors are each person's own");
  // Task 93: the labels are American; every British spelling a person may type folds onto them.
  assert.equal(normalize("Behaviour centre grey cancelled licence favourite catalogue theatre"), "behavior center gray canceled license favorite catalog theater");
  assert.deepEqual(find("behaviour"), find("behavior"));
  for (const [typo, want] of [["pasword", "mail"], ["strpie", "stripe"], ["backpus", "backups"], ["refnud", "payment-history"], ["timzone", "site.timeZone"]] as const) {
    assert.ok(top(typo, 5).includes(want), `${typo} → ${top(typo, 5).join(", ")} (wanted ${want})`);
  }
  // A typo is one edit for a short word, two for a long one; three letters must be right.
  assert.equal(wordMatch("pasword", "password"), 0.6);
  assert.equal(wordMatch("tts", "tos"), 0);
  assert.equal(wordMatch("size", "site"), 0, "four letters must be right: text size is not the site");
  assert.equal(wordMatch("ab", "abc"), 0.8, "the start of a short word");
  assert.equal(wordMatch("ban", "banner"), 0, "three letters are not the start of a long word");
  assert.equal(wordMatch("go", "goes"), 0.9, "a verb ending is the same word");
});

test("no result is a dead end: it says what to try", () => {
  const r = find("zzqqxx");
  assert.deepEqual(r.hits, []);
  assert.match(r.nothing ?? "", /Try one word for what it does/);
  assert.match(r.nothing ?? "", /“zzqqxx”/);
  assert.deepEqual(find("   "), { hits: [], outside: [], nothing: null });
});

test("a search reads names and words only: every hit is an address this install opens, and nothing it does not show", () => {
  for (const q of ["password", "stripe", "key", "secret", "token", "discord"]) {
    for (const h of find(q).hits) {
      assert.deepEqual(Object.keys(h).sort(), ["address", "item", "kind", "label", "where"], "a hit carries no value");
      assert.ok(resolveAdminAddress(h.address, rail), `${q}: ${h.address} opens`);
    }
  }
  // A key this install does not have is never a result.
  assert.ok(!adminFind("stripe secret", rail, { installed: (k) => !k.startsWith("stripe.") }).hits.some((h) => h.address.startsWith("stripe.")));
  // The search file never reads the settings view (values live only there).
  const src = stripComments(readFileSync(join(here, "adminFind.ts"), "utf8"));
  assert.doesNotMatch(src, /instanceAdminView|\.display\b|\.stored\b|getJson|fetch\(/);
  assert.match(src, /return \{ hits, outside, nothing: hits\.length \|\| outside\.length \? null : nothingFound\(query\) \};\n\}\n$/, "vacuity: read to the end");
});

test("every everyday word points at an address the panel has; every outside answer names a real door", () => {
  const all = new Set(allAddresses(rail));
  const targets = Object.keys(EVERYDAY);
  assert.ok(targets.length >= 50, `vacuity: ${targets.length} targets`);
  for (const t of targets) assert.ok(all.has(t), `EVERYDAY names ${t}, which is not an address`);
  // The doors the outside answers name are the account card's pages (lib/accountPages.ts).
  const pages = readFileSync(join(here, "../../lib/accountPages.ts"), "utf8");
  for (const o of OUTSIDE) {
    const door = /profile card → ([^→.]+?)(?: →|\.)/.exec(o.says)?.[1];
    assert.ok(door && pages.includes(`title: "${door}"`), `${o.says}: "${door}" is not a page of the account card`);
  }
});

test("the rail keeps the places a result is on (a setting found by an everyday word keeps its place in the rail)", () => {
  const onPlaces = new Set(find("who can join").hits.map((h) => h.item));
  assert.ok(onPlaces.has("site/community"), "matrix.registration's place");
  // The old words still match on their own.
  assert.ok(adminSearch(rail, "subathon").some((x) => x.id === "utility/timer"));
});
