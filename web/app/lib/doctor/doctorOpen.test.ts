// A Doctor fix line that names an Admin Panel place in words carries that place as data beside the
// words (config/doctor.mjs PLACES), and the Admin Panel's Doctor turns it into "Open it". Derived
// from the doctor's own source: a new line that names a place in words no PLACES row holds turns
// this red, as does a PLACES address the panel does not have. The words stay as the command prints.
// Run: node --test app/lib/doctor/doctorOpen.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCTOR } from "../doctor.generated.mjs";
import { stripComments } from "../sourceText.mjs";
import { adminRail } from "../../features/instance/adminLayout.ts";
import { resolveAdminAddress } from "../../features/instance/adminAddress.ts";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "../../../..");
const PLACES = DOCTOR.PLACES as unknown as readonly (readonly [string, string])[];
const NO_PLACE = DOCTOR.NO_PLACE as readonly string[];
const placeOf = DOCTOR.placeOf as (t: string) => string | null;

/** Every string literal of the doctor that mentions the Admin Panel (comments stripped). */
function panelLines(): string[] {
  const src = stripComments(readFileSync(join(REPO, "config/doctor.mjs"), "utf8"));
  const lits = src.match(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? [];
  return lits.map((l) => l.slice(1, -1).replace(/\\'/g, "'")).filter((l) => /Admin Panel/.test(l) && !PLACES.some(([w]) => w === l) && !NO_PLACE.includes(l));
}

test("every doctor line that names an Admin Panel place carries one (or says why it names none)", () => {
  const lines = panelLines();
  assert.ok(lines.length >= 24, `vacuity: only ${lines.length} lines mention the Admin Panel`);
  const bare = lines.filter((l) => !placeOf(l) && !NO_PLACE.some((w) => l.includes(w)));
  assert.deepEqual(bare, [], "a line names the Admin Panel without a PLACES row or a NO_PLACE reason");
  assert.ok(lines.filter((l) => placeOf(l)).length >= 20, "most lines carry a place");
});

test("every place the doctor names exists in the Admin Panel, card and setting included", () => {
  assert.ok(PLACES.length >= 18, `vacuity: ${PLACES.length} places`);
  const rail = adminRail();
  for (const [words, at] of PLACES) {
    const t = resolveAdminAddress(at, rail);
    assert.ok(t, `${words} → ${at}, which the panel does not have`);
  }
  // A card's words open that card, not only its page.
  assert.equal(placeOf("Check it (Admin Panel → Site → Site, card Backups)."), "backups");
  assert.equal(placeOf("Admin Panel → Payments → Connections, card Stripe: follow"), "stripe");
  assert.equal(placeOf("Admin Panel → Payments → Connections"), "payment-connections");
  assert.equal(placeOf("Run sudo blackbranch render."), null);
});

/** Facts that make the place-naming checks fail or warn. */
const FACTS = {
  hostState: "ok" as const,
  host: { at: "2026-11-11T10:00:00Z", signin: { read: true, slots: { google: { on: true, complete: false } } }, backup: { last: null } },
  site: {
    at: "2026-11-11T10:00:00Z",
    platforms: [{ id: "kick", label: "Kick", set: true, tested: true, ok: false, detail: "refused" }, { id: "twitch", label: "Twitch", set: true, tested: true, ok: true, detail: "" }],
    modules: [{ id: "stripe", on: true, servesMedia: false, owner: false, tests: [{ ok: false, detail: "bad key" }] }],
    skipped: ["Card payments (Stripe): The webhook (Admin Panel → Payments → Connections)"],
  },
  siteError: null,
};

test("a failing check opens the place its fix names; the judge's own place wins (which platform, which module, which provider)", () => {
  const rows = DOCTOR.evaluate(FACTS) as { id: string; status: string; fix: string; detail: string; open?: string }[];
  const row = (id: string) => rows.find((r) => r.id === id)!;
  assert.equal(row("platforms.credentials").status, "fail");
  assert.equal(row("platforms.credentials").open, "kick", "the generic \"the platform's tab\" opens the failing platform");
  assert.equal(row("modules.tests").open, "modules.stripe", "the failing module's own switch");
  assert.equal(row("signin.google").status, "fail");
  assert.equal(row("signin.google").open, "signin.google.enabled");
  assert.equal(row("modules.skipped").open, "payment-connections", "the first skipped step's place");
  // The words are untouched: the command prints exactly what it printed before.
  assert.match(row("platforms.credentials").fix, /^Admin Panel → Platforms → the platform's tab: correct the channel/);
  // A row whose fix names no place has no address, whatever its check's is.
  for (const r of rows) {
    if (!r.open) continue;
    assert.ok(placeOf(r.fix) || NO_PLACE.some((w) => r.fix.includes(w)) || r.id === "platforms.credentials" || r.id === "services.platforms",
      `${r.id}: an address beside a fix line that names no place`);
    assert.ok(resolveAdminAddress(r.open, adminRail()), `${r.id}: ${r.open} is not in the panel`);
  }
  assert.ok(rows.filter((r) => r.open).length >= 8, "vacuity: rows with a place");
  // The printout carries no address: the words are the terminal's.
  assert.doesNotMatch(DOCTOR.text(rows), /payment-connections|modules\.stripe|signin\.google\.enabled/);
});

test("the Admin Panel's Doctor shows Open it beside such a line, and says so when the place is not on this install", () => {
  const src = stripComments(readFileSync(join(here, "../../features/instance/DoctorPanel.tsx"), "utf8"));
  assert.match(src, /const place = needs && opener && r\.open \? r\.open : null;/);
  assert.match(src, /opener!\.can\(place\)/);
  assert.match(src, /<StateLabel>Not on this install<\/StateLabel>/, "a state label, not a sentence (task 103)");
  // The panel passes its opener; the Doctor is given it.
  const panel = stripComments(readFileSync(join(here, "../../features/instance/AdminPanel.tsx"), "utf8"));
  assert.match(panel, /<DoctorPanel opener=\{open\} \/>/);
  assert.match(src, /\.map\(\(r\) => <DoctorRowItem key=\{r\.id\} r=\{r\} opener=\{opener\} \/>\)/);
});
