// The panel split: the Mod Panel holds exactly its list of places, everything else is in the
// Admin Panel once, no label is in both, the plugin's place lands where it says, and the Admin
// Panel switches places without a navigation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adminRail, adminAtHref, adminSearch, adminPlacesFor, legacyAddress } from "./adminLayout.ts";
import { modPlaces, MOD_TARGET_PLACE, modSearch, searchModPlaces } from "../moderation/modLayout.ts";
import { adminPanels } from "../../lib/plugins/absent/admin.ts";
import { stripComments } from "../../lib/testSource.ts";

const web = join(import.meta.dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(web, p), "utf8");

test("the Mod Panel's places, plus Bans, with Display · Automod queue · Slow mode · Purge as ONE place", () => {
  assert.deepEqual(modPlaces().map((p) => p.label),
    ["Chat history", "Mod history", "Bans", "Reports", "Chat controls", "Lockdown", "Identity links"]);
  assert.equal(MOD_TARGET_PLACE, "bans", "a user card's shield opens Bans");
});

test("nothing that moved to the Admin Panel is still in the Mod Panel", () => {
  const raw = read("app/features/moderation/ModPanel.tsx");
  const panel = stripComments(raw);
  // A plugin's places came back on 2026-11-08 (task 30) through app/lib/plugins/mod.ts —
  // modPluginPlaces.test.ts — not the retired MOD_PANEL_TABS.
  for (const gone of ["TimerSection", "BarSection", "EffectsSection", "BadgesSection", "SupportSection", "PaymentsSection", "MOD_PANEL_TABS"]) {
    assert.ok(!panel.includes(gone), `ModPanel still renders ${gone}`);
  }
  assert.match(raw, /\{shown === "identity" && <IdentitySection note=\{note\} \/>\}\s*\{pluginPlace && <pluginPlace\.Panel note=\{note\} \/>\}\s*<\/div>\s*<\/RailLayout>[\s\S]*?<ModUndoToast \/>\s*<\/div>\s*\);\s*\}\s*$/, "read to its end");
});

test("the moved places are in the Admin Panel, once each", () => {
  const ids = adminRail([]).map((x) => x.id);
  for (const id of ["timer", "support-bar", "badges", "support-tickets", "payment-history"]) {
    assert.equal(ids.filter((x) => x === id).length, 1, `${id} placed once`);
  }
  // The stream's own places sit side by side in the Stream group, none nested.
  const stream = adminRail([]).filter((x) => x.section === "stream");
  assert.deepEqual(stream.map((x) => x.id), ["player", "past-streams", "obs", "timer", "support-bar", "voice", "webhooks"]);
});

test("no label is in both panels", () => {
  const mod = new Set(modPlaces().map((p) => p.label.toLowerCase()));
  const plugin = [{ section: "ai", key: "behavior", label: "Bot behavior", after: "bot" }];
  const admin = adminRail(plugin);
  assert.ok(admin.length >= 20, `vacuity: ${admin.length} admin places`);
  for (const a of admin) {
    assert.ok(!mod.has(a.label.toLowerCase()), `"${a.label}" is in both panels`);
    assert.ok(!mod.has(a.group.toLowerCase()), `"${a.group}" (a group) is a mod label`);
  }
});

test("a plugin's place follows the place it names, at the same depth; without a plugin there is none", () => {
  assert.deepEqual(adminPanels, []);
  const rail = adminRail([{ section: "ai", key: "behavior", label: "Bot behavior", after: "bot" }]);
  const ai = rail.filter((x) => x.section === "ai").map((x) => `${x.id}${x.plugin ? "*" : ""}`);
  assert.deepEqual(ai, ["models", "bot", "behavior*", "helpdesk", "embeddings"]);
  // One naming a place that does not exist goes to its group's end.
  const end = adminRail([{ section: "site", key: "x", label: "X", after: "nope" }]).filter((x) => x.section === "site").at(-1)!;
  assert.deepEqual([end.id, end.plugin], ["x", true]);
  // A plugin may not shadow a product place.
  assert.equal(adminRail([{ section: "ai", key: "bot", label: "Mine" }]).filter((x) => x.id === "bot").length, 1);
});

test("the owner plugin registers its bot controls through the seam, as AI → Chat bot → Bot behavior", () => {
  const seam = stripComments(read("app/lib/plugins/admin.ts"));
  assert.match(seam, /import \{ adminPanels \} from "@owner\/admin";/);
  assert.match(stripComments(read("app/features/instance/AdminPanel.tsx")), /import \{ ADMIN_PLUGIN_PANELS \} from "@\/app\/lib\/plugins\/admin";/);
});

test("URLs: a place is /admin?at=<its id> (the old /admin/<section>?sub=<sub> still opens it)", () => {
  const rail = adminRail([]);
  assert.equal(adminAtHref(legacyAddress(rail, "utility", "timer")), "/admin?at=timer");
  assert.equal(adminAtHref(legacyAddress(rail, "doctor", null)), "/admin?at=doctor");
  assert.equal(legacyAddress(rail, "site", "nope"), "name-and-look", "an unknown sub opens the old section's first place");
});

test("search finds a place by a key on it, and the mod search by its words", () => {
  const rail = adminRail([]);
  assert.ok(adminSearch(rail, "stripe").some((x) => x.id === "payments-stripe"));
  assert.ok(adminSearch(rail, "subathon").some((x) => x.id === "timer"));
  assert.equal(adminSearch(rail, "").length, rail.length);
  assert.deepEqual(adminSearch(rail, "zzzz-nothing"), []);
  assert.deepEqual(modSearch("raid"), ["lockdown"]);
  assert.ok(modSearch("whitelist").includes("controls"));
  assert.ok(modSearch("slow mode").includes("controls"));
});

test("one search for both panels: each lists the other's places, and a key's hint matches", () => {
  assert.ok(adminSearch(adminRail([]), "install prompt").some((x) => x.id === "name-and-look"), "the site name's description");
  assert.deepEqual(adminPlacesFor("", []), [], "an empty query lists nothing from the other panel");
  assert.ok(adminPlacesFor("stripe", []).some((x) => x.panel === "admin" && x.id === "payments-stripe"));
  assert.deepEqual(searchModPlaces("purge"), [{ panel: "mod", id: "controls", label: "Chat controls" }]);
  assert.deepEqual(searchModPlaces("   "), []);
});

test("a place switch is client state + pushState, never a router navigation", () => {
  const raw = read("app/features/instance/AdminPanel.tsx");
  const panel = stripComments(raw);
  assert.doesNotMatch(panel, /router\.push|useRouter/);
  assert.match(panel, /if \(syncUrl\) window\.history\.pushState\(null, "", adminAtHref\(it\.id\)\);/);
  assert.match(panel, /window\.addEventListener\("popstate", onPop\);/);
  // The scan above asserts an absence: the file was read to its end.
  assert.match(raw, /<TwitchBotConnect note=\{note\} reload=\{inst\} \/>\}\s*<\/>\s*\);\s*\}\s*$/, "read to its end");
});

test("the pages render the same windows, never a bare page of links", () => {
  const admin = stripComments(read("app/(main)/admin/[section]/page.tsx"));
  assert.match(admin, /return <AdminPopout section=\{section\} sub=\{typeof sub === "string" \? sub : undefined\} at=\{isAddress\(at\) \? at : undefined\} \/>;/);
  assert.match(admin, /if \(!\(await requireAdmin\(\)\)\) redirect\("\/"\);/);
  assert.doesNotMatch(admin, /<Link|← Mod panel/);
  const pop = stripComments(read("app/(main)/admin/[section]/AdminPopout.tsx"));
  assert.match(pop, /<AdminWindow popout section=\{section\} sub=\{sub\}/);
  const win = stripComments(read("app/features/instance/AdminWindow.tsx"));
  // `ask` (#247): asking again for the same place — the Stream tab's settings jumps — moves the panel there.
  assert.match(win, /<AdminPanel section=\{place \? undefined : section\} initialSub=\{place \? undefined : sub\} at=\{place \?\? at\} ask=\{ask\} syncUrl=\{popout\} onPlace=\{setHref\} onOpenMod=\{onOpenMod\} onLeave=\{popout \? undefined : onClose\} \/>/);
  assert.match(win, /title="Admin panel"/);
});

test("the profile card offers the Admin panel to admins only", () => {
  const card = stripComments(read("app/components/ProfileCardBody.tsx"));
  // The user-menu card: the badge's admin flag. Home's own card (task 102): the flag Home counts the
  // row from (`sections.admin`), which is the page's own admin read (HomeTab ownPanels).
  assert.match(card, /\{\(sections \? sections\.admin : badges\.isAdmin\) && \(\s*<Row onClick=\{onOpenAdmin\}/);
  const tab = stripComments(read("app/features/home/HomeTab.tsx"));
  assert.match(tab, /const ownPanels = \{ mod: view\.signedIn && home\.isMod, admin: view\.signedIn && home\.isAdmin \};/);
});

test("Mod history: shows 8, then 16, then pages of 16, with a search", () => {
  const sec = stripComments(read("app/features/moderation/sections/HistorySection.tsx"));
  assert.match(sec, /const FIRST = 8;/);
  assert.match(sec, /const PAGE = 16;/);
  assert.match(sec, /page === 0 && hasMore && <button className=\{btn\} onClick=\{\(\) => setPage\(1\)\}>Show 16<\/button>/);
  assert.match(sec, /aria-label="Search the mod history"/);
  const route = stripComments(read("app/api/mod/log/route.ts"));
  assert.match(route, /LIMIT \$1 OFFSET \$2/);
  assert.match(route, /COALESCE\(l\.reason, ''\) ILIKE '%' \|\| \$\$\{n\}::text \|\| '%'/);
});

test("the panel shell has no pinned service strip at the top: those facts are the Doctor's rows", () => {
  const raw = read("app/features/instance/AdminPanel.tsx");
  // Vacuity: the whole file was read (it ends with the place's last return).
  assert.match(raw, /\s*<\/>\s*\);\s*\}\s*$/);
  assert.doesNotMatch(stripComments(raw), /ProcessStrip|inst\.processes|aria-label="Service state"/);
  assert.doesNotMatch(stripComments(read("app/features/instance/parts.tsx")), /ProcessStrip/);
  // The same facts stay in the Doctor: each service answers and has loaded the saved settings.
  assert.match(read("../config/doctor.mjs"), /answers, saved settings loaded/);
});
