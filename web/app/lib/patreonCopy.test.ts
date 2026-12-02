// What a person reads about their Patreon link (task 71), against fixed dates.
// Task 101 (k, 2026-11-20: "the patreon link button is shown with like a paragraph of small text"):
// the row is the button and ONE short line — its state. No "what linking does", no privacy
// paragraph, no "press Check again" instructions. Paying twice keeps its one line: money is lost.
// After the review (B): before linking, that one line is the privacy promise — the moment a person
// decides to link is the moment it matters; once linked it is never repeated.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { patreonWords } from "./patreonCopy.ts";
import type { PatreonStatus } from "./subscriptions/patreon.ts";

const NOW = new Date("2026-11-15T12:00:00Z");
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const base: PatreonStatus = { offered: true, perksOn: true, linkedAt: "2026-11-10T00:00:00Z", unlinking: false, membership: null, payingTwice: false };
const mem = (o: Partial<NonNullable<PatreonStatus["membership"]>>) => ({ status: "active", tier: "supporter", renews: true, periodEnd: "2026-12-01T08:00:00Z", accessUntil: "2026-12-04T08:00:00Z", entitles: true, ...o });
const w = (s: Partial<PatreonStatus>) => patreonWords({ ...base, ...s }, NOW, fmt);

/** Every state the row can be in. */
const ALL: Partial<PatreonStatus>[] = [
  { linkedAt: null }, { linkedAt: null, perksOn: false }, { unlinking: true }, {},
  { membership: mem({}) }, { membership: mem({ renews: false, accessUntil: "2026-12-01T08:00:00Z" }) },
  { membership: mem({}), payingTwice: true }, { perksOn: false, membership: mem({ entitles: false }) },
  { membership: mem({ entitles: false, status: "pending" }) }, { membership: mem({ entitles: false, status: "past_due" }) },
  { membership: mem({ entitles: false, status: "ended" }) }, { membership: mem({ entitles: false, tier: null }) },
  { membership: mem({ entitles: false, accessUntil: "2026-11-01T00:00:00Z" }) },
];

test("one short line in every state: no second line, no privacy paragraph", () => {
  for (const s of ALL) {
    const x = w(s) as Record<string, unknown>;
    assert.deepEqual(Object.keys(x).sort(), ["canCheck", "line", "warn"], JSON.stringify(s));
    const words = String(x.line).split(/\s+/).length;
    assert.ok(words <= 9, `short: "${x.line}" (${words} words)`);
    assert.doesNotMatch(String(x.line), /Press|Link it so/, String(x.line));
    // The real-name promise only where the person decides to link.
    if (s.linkedAt !== null) assert.doesNotMatch(String(x.line), /real name/, String(x.line));
  }
});

test("not linked: the state, and nothing to check", () => {
  // Where the person decides to link: the one line is the privacy promise (review B, task 85's sentence).
  assert.equal(w({ linkedAt: null }).line, "Linking never shows your real name.");
  assert.equal(w({ linkedAt: null }).canCheck, false);
});

test("Supporter through Patreon: until when", () => {
  assert.equal(w({ membership: mem({}) }).line, "Supporter through Patreon · renews 2026-12-01");
  assert.equal(w({ membership: mem({ renews: false, accessUntil: "2026-12-01T08:00:00Z" }) }).line, "Supporter through Patreon until 2026-12-01");
});

test("paying twice is the one line, in amber (money is lost)", () => {
  const x = w({ membership: mem({}), payingTwice: true });
  assert.equal(x.warn, true);
  assert.match(x.line, /paying twice/i);
  assert.match(x.line, /Support/, "says where to cancel one");
});

test("not entitled: each reason in a few words, with Check again", () => {
  assert.match(w({ membership: mem({ entitles: false, status: "pending" }) }).line, /waiting/i);
  assert.match(w({ membership: mem({ entitles: false, status: "past_due" }) }).line, /declined/);
  assert.match(w({ membership: mem({ entitles: false, status: "ended" }) }).line, /ended/);
  assert.match(w({ membership: mem({ entitles: false, tier: null }) }).line, /no perks/);
  assert.match(w({ membership: mem({ entitles: false, accessUntil: "2026-11-01T00:00:00Z" }) }).line, /ended 2026-11-01/);
  assert.equal(w({ membership: mem({ entitles: false, status: "pending" }) }).canCheck, true);
  assert.equal(w({ membership: mem({ entitles: false, status: "past_due" }) }).warn, true);
});

test("perks off: linked means credit only, and nothing to check", () => {
  const x = w({ perksOn: false, membership: mem({ entitles: false }) });
  assert.equal(x.line, "Linked");
  assert.equal(x.canCheck, false);
});

test("linked, no membership found yet", () => {
  assert.equal(w({}).line, "Linked · no membership yet");
  assert.equal(w({}).canCheck, true);
});

test("an Unlink that did not finish says so, and offers Unlink again (not Check again)", () => {
  const u = w({ unlinking: true });
  assert.match(u.line, /^Unlinking/);
  assert.equal(u.canCheck, false);
});

test("the row draws the line and nothing else (no hint, no privacy line)", () => {
  const row = readFileSync(join(import.meta.dirname, "..", "components", "PatreonLink.tsx"), "utf8");
  assert.doesNotMatch(row, /words\.hint|words\.privacy|data-patreon-privacy/);
  assert.match(row, /\{words\.line\}/);
});
