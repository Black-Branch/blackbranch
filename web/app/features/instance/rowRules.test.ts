// The panels redesign's row rules (task 88), the pure half: the five switches named for what On
// does (rule 7), how wide a box is (rule 1), where a setup guide sits and when its steps fold
// (rule 6). The rendered half is rowRules.render.test.ts.
// Run: node --test app/features/instance/rowRules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ON_NAMES, rowLabel, switchShownOn, storedForShown, boxWidthFor, guideDone, guideCard } from "./keyRowText.ts";
import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import { KEY_GROUPS } from "./adminLayout.ts";

const SCHEMA = INSTANCE_KEYS as readonly { key: string; label: string; kind: string }[];

test("rule 7: the five switches named for switching OFF are named for what On does; the schema's label and key are untouched", () => {
  assert.deepEqual(Object.keys(ON_NAMES).sort(), ["chat.autoPin.off", "chat.spotlight.off", "leaderboard.hidden", "leaderboard.off", "player.embedsOff"]);
  for (const [key, on] of Object.entries(ON_NAMES)) {
    const e = SCHEMA.find((x) => x.key === key);
    assert.ok(e, `${key} is a schema key`);
    assert.notEqual(on.label, e!.label, `${key}: a new label`);
    assert.doesNotMatch(on.label, /\b(off|turn off|hide|hidden|switched off)\b/i, `${key}: "${on.label}" names what On does`);
    assert.doesNotMatch(on.hint, /^On = .*(never|no longer|not)\b/i, `${key}: its help reads in the new sense`);
    assert.equal(rowLabel({ key, label: e!.label }), on.label);
  }
  // A key not on the list keeps its own label.
  assert.equal(rowLabel({ key: "chat.autoPin.votes", label: "Upvotes to pin" }), "Upvotes to pin");
});

test("rule 7: an inverted switch shows the opposite of what is stored, and a flip stores the stored sense", () => {
  // chat.autoPin.off stored false = auto-pin works = the "Auto-pin" switch shows On.
  assert.equal(switchShownOn("chat.autoPin.off", false), true);
  assert.equal(switchShownOn("chat.autoPin.off", true), false);
  assert.equal(storedForShown("chat.autoPin.off", false), true, "switching Auto-pin off stores chat.autoPin.off = true");
  assert.equal(storedForShown("chat.autoPin.off", true), false);
  // Every other switch is as stored.
  assert.equal(switchShownOn("modules.obs", true), true);
  assert.equal(storedForShown("modules.obs", false), false);
  // The two lists already show one switch per thing with on = offered: only their name changes.
  assert.equal(ON_NAMES["player.embedsOff"]!.invert, false);
  assert.equal(ON_NAMES["leaderboard.hidden"]!.invert, false);
  for (const k of ["chat.autoPin.off", "chat.spotlight.off", "leaderboard.off"]) assert.equal(ON_NAMES[k]!.invert, true, k);
});

test("rule 1: a box is as wide as what goes in it", () => {
  assert.equal(boxWidthFor({ key: "chat.autoPin.votes", kind: "number", secret: false }, "3"), "number");
  assert.equal(boxWidthFor({ key: "streamer.displayName", kind: "string", secret: false }, "Casey"), "short");
  assert.equal(boxWidthFor({ key: "stripe.secretKey", kind: "secret", secret: true }, ""), "long");
  assert.equal(boxWidthFor({ key: "ntfy.wakeUrl", kind: "url", secret: false }, ""), "long");
  assert.equal(boxWidthFor({ key: "auth.federatedDeny", kind: "list", secret: false }, ""), "long");
  // A short kind holding a long value is not cut off.
  assert.equal(boxWidthFor({ key: "site.tagline", kind: "string", secret: false }, "x".repeat(40)), "long");
});

const page = (steps: { test?: string | null; fields: string[] }[]) => ({ steps: steps.map((s) => ({ test: s.test ?? null, fields: s.fields.map((key) => ({ key })) })) });
const k = (key: string, over: Record<string, unknown> = {}) => ({ key, stored: null, tests: [] as { ok: boolean; testedAt: string }[], packages: [{ package: "web", display: null as unknown }], ...over });

test("rule 6: a guide's steps stay open until its connection's check passes", () => {
  const p = page([{ fields: ["stripe.publishableKey"] }, { test: "stripe.secretKey", fields: ["stripe.secretKey"] }]);
  assert.equal(guideDone(p, [k("stripe.secretKey"), k("stripe.publishableKey")]), false, "never checked: open");
  assert.equal(guideDone(p, [k("stripe.secretKey", { tests: [{ ok: false, testedAt: "2026-11-17T00:00:00Z" }] })]), false, "check failed: open");
  assert.equal(guideDone(p, [k("stripe.secretKey", { tests: [{ ok: true, testedAt: "2026-11-17T00:00:00Z" }] })]), true, "check passed: folded");
  // A guide with no check: folded once every field it asks for holds a value.
  const q = page([{ fields: ["platform.kick.slug"] }]);
  assert.equal(guideDone(q, [k("platform.kick.slug")]), false);
  assert.equal(guideDone(q, [k("platform.kick.slug", { packages: [{ package: "web", display: "chan" }] })]), true);
  assert.equal(guideDone({ steps: [] }, []), false, "a guide with nothing to check stays open");
});

test("rule 6: a guide sits in the card that holds its switch (or its first field), after the switch", () => {
  const groups = KEY_GROUPS.filter((g) => g.section === "payments" && g.sub === "connections");
  assert.equal(guideCard("module:stripe", page([{ fields: ["stripe.publishableKey"] }]), groups)?.id, "stripe");
  assert.equal(guideCard("module:paypal", page([{ fields: ["paypal.clientId"] }]), groups)?.id, "paypal");
  assert.equal(guideCard("core:donations", page([{ fields: ["kofi.verificationToken"] }]), groups)?.id, "donation-services");
  // A module whose switch is a card of its own (OBS): the guide stays where it is, under that card.
  const obs = KEY_GROUPS.filter((g) => g.section === "utility" && g.sub === "obs");
  assert.equal(guideCard("module:obs", page([{ fields: ["timer.pauseScene"] }]), obs), null, "not the Timer card, though it holds a field");
});

test("rule 7 and getting there: search finds a renamed switch by its new name AND its old one, and shows the new", async () => {
  const { adminFind } = await import("./adminFind.ts");
  const { adminRail, adminSearch } = await import("./adminLayout.ts");
  const rail = adminRail();
  for (const [key, on] of Object.entries(ON_NAMES)) {
    const old = SCHEMA.find((x) => x.key === key)!.label;
    for (const q of [on.label, old]) {
      const hit = adminFind(q, rail, { limit: 20 }).hits.find((h) => h.address === key);
      assert.ok(hit, `"${q}" finds ${key}`);
      assert.equal(hit!.label, on.label, `${key} is listed by its new name`);
    }
    assert.ok(adminSearch(rail, on.label).length > 0, `the rail filter knows "${on.label}"`);
  }
});

test("rule 6 on a page: a guide whose switch is a card of its own comes right after that card, before the page's other cards", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./AdminPanel.tsx", import.meta.url), "utf8");
  const at = (s: string) => { const i = src.indexOf(s); assert.ok(i >= 0, `AdminPanel has ${s}`); return i; };
  const sw = at("groups={groups.filter(isSwitch)}");
  const guide = at("<SetupGuides guides={loose} keys={inst.keys} />");
  assert.ok(sw < guide && guide < at("<RigPanel note={note} />") && guide < at("<WebhooksPanel note={note} />") && guide < at("<AnnouncePanel note={note}"));
});

test("every secret box in the Admin Panel is opted out of password managers the one way (task 85's rule, made general)", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dirs = ["app/features/instance", "app/features/moderation", "app/features/moderation/sections"].map((d) => join(import.meta.dirname, "../../..", d));
  let boxes = 0;
  for (const d of dirs) for (const f of readdirSync(d).filter((x) => x.endsWith(".tsx"))) {
    const src = readFileSync(join(d, f), "utf8");
    assert.doesNotMatch(src, /type="password"/, `${f}: a secret box spreads SECRET_BOX instead of its own type="password"`);
    boxes += (src.match(/\.\.\.(\(k\.secret \? )?SECRET_BOX\b/g) ?? []).length;
  }
  assert.ok(boxes >= 4, `vacuity: ${boxes} secret boxes found (KeyCards, two AI connection keys, the Discord bot token)`);
  const rows = readFileSync(join(import.meta.dirname, "../../components/SettingRows.tsx"), "utf8");
  assert.match(rows, /export const SECRET_BOX = \{ type: "password", autoComplete: "new-password", spellCheck: false, "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" \} as const;/);
});
