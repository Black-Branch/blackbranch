// A Patreon membership → a subscription record (task 71): the money rules, one case each.
// "Entitlement comes from a paid period, never from intent" — every case below that must NOT entitle
// is a way Patreon can report a membership nobody has paid for (yet). The entitlement itself is read
// through the one fragment (patreon.test.ts); here, what the record says.
import test from "node:test";
import assert from "node:assert/strict";
import { parsePatreonTierMap, patreonObservation, RENEWAL_BRIDGE_DAYS, type PatreonMember } from "./patreonRecords.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-11-15T12:00:00.000Z");
const MAP = { "1001": "supporter" } as const;

function m(over: Partial<PatreonMember> = {}): PatreonMember {
  return {
    memberId: "0b1c2d3e-0000-4000-8000-000000000001", userId: "4242", campaignId: "77",
    patronStatus: "active_patron", lastChargeStatus: "Paid", lastChargeDate: "2026-11-01T08:00:00.000+00:00",
    nextChargeDate: "2026-12-01T08:00:00.000+00:00", pledgeCadence: 1, isFreeTrial: false, isGifted: false,
    tierIds: ["1001"], ...over,
  };
}
const obs = (member: PatreonMember | null, tierMap: Record<string, string> = MAP, prior: { periodEnd: Date | null } | null = null) =>
  patreonObservation(member, { memberId: member?.memberId ?? "gone-member", tierMap: parsePatreonTierMap(tierMap), observedAt: NOW, prior });
const entitles = (o: ReturnType<typeof obs>) =>
  o.tier !== null && (o.status === "active" || o.status === "past_due") && (o.accessUntil === null || o.accessUntil.getTime() > NOW.getTime());

test("paid this period, a mapped tier → active to the paid period's end, plus the renewal bridge", () => {
  const o = obs(m());
  assert.equal(o.provider, "patreon");
  assert.equal(o.externalId, "0b1c2d3e-0000-4000-8000-000000000001");
  assert.equal(o.accountRef, "4242");
  assert.equal(o.tier, "supporter");
  assert.equal(o.status, "active");
  assert.equal(o.renews, true);
  assert.equal(o.periodEnd?.toISOString(), "2026-12-01T08:00:00.000Z");
  assert.equal(o.accessUntil?.toISOString(), new Date(Date.parse("2026-12-01T08:00:00.000Z") + RENEWAL_BRIDGE_DAYS * DAY).toISOString());
  assert.equal(o.providerStatus, "active_patron/Paid");
  assert.ok(entitles(o));
});

test("the paid period is what the CHARGE paid for: a next charge further out than the charge's cycle never stretches it", () => {
  // next_charge_date six months away on a monthly pledge (a data oddity): access runs a month from the charge.
  const o = obs(m({ nextChargeDate: "2027-05-01T08:00:00.000+00:00" }));
  assert.equal(o.periodEnd?.toISOString(), "2026-12-01T08:00:00.000Z");
  // An annual pledge pays for twelve months.
  const yearly = obs(m({ pledgeCadence: 12, nextChargeDate: "2027-11-01T08:00:00.000+00:00" }));
  assert.equal(yearly.periodEnd?.toISOString(), "2027-11-01T08:00:00.000Z");
});

test("a paid charge from a period that is over does not entitle (a stale Paid)", () => {
  const o = obs(m({ lastChargeDate: "2026-09-01T08:00:00.000+00:00", nextChargeDate: "2026-10-01T08:00:00.000+00:00" }));
  assert.equal(entitles(o), false);
});

test("a tier the streamer mapped to nothing — or did not map — gives nothing (perks are off by default)", () => {
  assert.equal(obs(m(), {}).tier, null);
  assert.equal(entitles(obs(m(), {})), false);
  assert.equal(obs(m({ tierIds: ["9999"] })).tier, null);
  assert.equal(obs(m({ tierIds: [] })).tier, null);
});

test("not paid → never entitles: Pending, a free trial, a gifted membership with no charge, no charge at all", () => {
  for (const over of [
    { lastChargeStatus: "Pending" },
    { lastChargeStatus: null, lastChargeDate: null, isFreeTrial: true },
    { lastChargeStatus: null, lastChargeDate: null, isGifted: true },
    { lastChargeStatus: null, lastChargeDate: null },
    { lastChargeStatus: "Paid", lastChargeDate: null },
    { lastChargeStatus: "Other" },
  ] as Partial<PatreonMember>[]) {
    const o = obs(m(over));
    assert.equal(o.status, "pending", JSON.stringify(over));
    assert.equal(entitles(o), false, JSON.stringify(over));
  }
});

test("a declined renewal → past_due whose access ended when the unpaid period began (never Stripe's dunning grace)", () => {
  const o = obs(m({ patronStatus: "declined_patron", lastChargeStatus: "Declined", lastChargeDate: "2026-11-14T08:00:00.000+00:00" }));
  assert.equal(o.status, "past_due");
  assert.equal(o.accessUntil?.toISOString(), "2026-11-14T08:00:00.000Z");
  assert.equal(entitles(o), false);
});

test("a refunded, fraud-refunded or deleted charge → ended: a refunded payment is not a paid period", () => {
  for (const s of ["Refunded", "Fraud", "Deleted", "refunded"]) {
    const o = obs(m({ lastChargeStatus: s }));
    assert.equal(o.status, "ended", s);
    assert.equal(entitles(o), false, s);
  }
});

test("a cancelled pledge that was paid keeps its paid period, with no bridge (no renewal is coming)", () => {
  const o = obs(m({ patronStatus: "former_patron", nextChargeDate: null }));
  assert.equal(o.status, "active");
  assert.equal(o.renews, false);
  assert.equal(o.accessUntil?.toISOString(), "2026-12-01T08:00:00.000Z");
  assert.ok(entitles(o));
  // …and once that period is over, nothing.
  const later = patreonObservation(m({ patronStatus: "former_patron", nextChargeDate: null }), {
    memberId: m().memberId, tierMap: parsePatreonTierMap(MAP), observedAt: new Date("2026-12-02T00:00:00Z"), prior: null });
  assert.ok(later.accessUntil && later.accessUntil.getTime() < Date.parse("2026-12-02T00:00:00Z"));
});

test("a former patron who never paid → ended", () => {
  const o = obs(m({ patronStatus: "former_patron", lastChargeStatus: "Declined" }));
  assert.equal(o.status, "ended");
  assert.equal(entitles(o), false);
  assert.equal(obs(m({ patronStatus: null })).status, "ended");
});

test("a member Patreon no longer has → ended, keeping what the record knew of its period", () => {
  const prior = { periodEnd: new Date("2026-12-01T08:00:00Z") };
  const o = obs(null, MAP, prior);
  assert.equal(o.status, "ended");
  assert.equal(o.providerStatus, "missing");
  assert.equal(o.tier, null);
  assert.equal(o.periodEnd?.toISOString(), "2026-12-01T08:00:00.000Z");
  assert.equal(entitles(o), false);
});

test("the tier map: only known site tiers, only own properties, only Patreon-shaped ids; anything else is an empty map", () => {
  assert.deepEqual(parsePatreonTierMap('{"1001":"supporter","1002":"nothing","x y":"supporter","1003":"toString"}'), { "1001": "supporter" });
  assert.deepEqual(parsePatreonTierMap({ "1001": "supporter" }), { "1001": "supporter" });
  assert.deepEqual(parsePatreonTierMap(null), {});
  assert.deepEqual(parsePatreonTierMap("not json"), {});
  assert.deepEqual(parsePatreonTierMap("[1,2]"), {});
  assert.deepEqual(parsePatreonTierMap({ ["__proto__"]: "supporter" }), {});
  // Bounded: a map of thousands is refused whole rather than read in part.
  const huge = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [String(i + 1), "supporter"]));
  assert.deepEqual(parsePatreonTierMap(huge), {});
});

// ── An unpaid charge on top of a paid period (second seat F5, the same class as the trial) ───────
const PAID_NOV = { periodEnd: new Date("2026-12-01T08:00:00.000Z"), tier: "supporter", status: "active" };
const upgradeAt = "2026-11-10T08:00:00.000+00:00";

test("an upgrade whose charge is DECLINED keeps the tier they paid for, to the end of the period they paid for", () => {
  for (const over of [
    { lastChargeStatus: "Declined", lastChargeDate: upgradeAt, tierIds: ["2002"] },
    { patronStatus: "declined_patron", lastChargeStatus: "Declined", lastChargeDate: upgradeAt, tierIds: ["2002"] },
    { lastChargeStatus: "Pending", lastChargeDate: upgradeAt, tierIds: ["2002"] },
  ] as Partial<PatreonMember>[]) {
    const o = patreonObservation(m(over), { memberId: m().memberId, tierMap: parsePatreonTierMap(MAP), observedAt: NOW, prior: PAID_NOV });
    assert.equal(o.tier, "supporter", `${JSON.stringify(over)}: the paid tier was lost`);
    assert.ok(entitles(o), `${JSON.stringify(over)}: the paid period was lost`);
    assert.equal(o.accessUntil?.toISOString(), PAID_NOV.periodEnd.toISOString(), "kept past what was paid");
  }
});

test("a declined RENEWAL at the period's end keeps nothing more (the paid period is over)", () => {
  const at = new Date("2026-12-02T00:00:00Z");
  const o = patreonObservation(m({ patronStatus: "declined_patron", lastChargeStatus: "Declined", lastChargeDate: "2026-12-01T08:00:00.000+00:00" }),
    { memberId: m().memberId, tierMap: parsePatreonTierMap(MAP), observedAt: at, prior: PAID_NOV });
  assert.ok(o.accessUntil && o.accessUntil.getTime() <= at.getTime(), "a declined renewal gave time nobody paid for");
});

// ── A free trial on top of a paid period (reviewer, task 71 round 1) ─────────────────────────────
// Patreon's member read does not say which tier the last (Paid) charge paid for: during a trial,
// `currently_entitled_tiers` is the TRIAL's tier. What is owed is the period that charge paid for, at
// the tier it was paid at — known only from the record written before the trial started.
const ORDER = ["supporter", "vip"] as const;            // a test-only second, higher tier
const TWO = { "1001": "supporter", "2002": "vip" } as unknown as Parameters<typeof patreonObservation>[1]["tierMap"];
const PAID_END = new Date("2026-12-01T08:00:00.000Z");   // the period the Nov 1 charge paid for
const trial = (prior: Parameters<typeof patreonObservation>[1]["prior"], over: Partial<PatreonMember> = {}) =>
  patreonObservation(m({ isFreeTrial: true, tierIds: ["2002"], nextChargeDate: "2026-11-22T08:00:00.000+00:00", ...over }),
    { memberId: m().memberId, tierMap: TWO, observedAt: NOW, prior, order: ORDER });

test("a free trial on a HIGHER tier, over a paid lower one: the paid period stays at the paid tier — never the trial's", () => {
  const o = trial({ periodEnd: PAID_END, tier: "supporter", status: "active" });
  assert.equal(o.tier, "supporter", "the trial's tier was given");
  assert.equal(o.status, "active");
  assert.equal(o.accessUntil?.toISOString(), PAID_END.toISOString(), "no more than the paid period, no bridge");
  assert.match(o.providerStatus, /trial/);
});

test("a free trial over a paid tier that gave NOTHING here: still nothing (the trial pays for nothing)", () => {
  // The reviewer's sequence on the product's one tier: the paid tier maps to nothing, the trial's to Supporter.
  const o = trial({ periodEnd: PAID_END, tier: null, status: "active" }, { tierIds: ["1001"] });
  assert.equal(o.tier, null);
  assert.equal(entitles(o), false);
});

test("a free trial with nothing known of the paid charge (linked during the trial): nothing — the lower, known entitlement", () => {
  const onSupporter = { tierIds: ["1001"] };
  assert.equal(entitles(trial(null, onSupporter)), false);
  // A record from an EARLIER charge's period is not this charge's.
  assert.equal(entitles(trial({ periodEnd: new Date("2026-10-01T08:00:00.000Z"), tier: "supporter", status: "active" }, onSupporter)), false);
  // A record that did not entitle (pending) is not a paid period.
  assert.equal(entitles(trial({ periodEnd: PAID_END, tier: "supporter", status: "pending" }, onSupporter)), false);
});

test("a free trial with no paid charge at all: pending", () => {
  const o = trial({ periodEnd: PAID_END, tier: "supporter", status: "active" }, { lastChargeStatus: null, lastChargeDate: null });
  assert.equal(o.status, "pending");
  assert.equal(entitles(o), false);
});

test("a free trial on a LOWER (or unmapped) tier over a paid higher one keeps the paid tier to the paid period's end — what was paid is owed", () => {
  assert.equal(trial({ periodEnd: PAID_END, tier: "vip", status: "active" }, { tierIds: ["1001"] }).tier, "vip");
  const o = trial({ periodEnd: PAID_END, tier: "supporter", status: "active" }, { tierIds: ["9999"] });
  assert.equal(o.tier, "supporter");
  assert.equal(o.accessUntil?.toISOString(), PAID_END.toISOString());
});
