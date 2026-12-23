// Tiers as an install sets them (`billing.tiers`), read through the real settings reader: the one
// perk answer, the highest of several holdings, what a save is refused for, and which badges a
// tier's holders wear. Made-up people only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createInstanceReader } from "./instanceConfigServer.ts";
import { hasPerk, highestTier, isTierId, tierById, tierByPriceId, tierHasPerk, tierList, tiersWithPerk } from "./tiers.ts";
import { PERKS, lessThanBelow, mintTierId, parseTierList, tierListProblem } from "./tierList.ts";
import { badgeWear } from "./publicBadges.ts";

const STAFF = "@tier-streamer:site.test";
const quiet = { warn() {}, error() {}, log() {} };
const R = globalThis as typeof globalThis & { __instanceReader?: ReturnType<typeof createInstanceReader> };

/** The site's settings reader holding `tiers` as billing.tiers (undefined = unset). */
async function setTiers(tiers: unknown, supporterPrice = "price_supporter") {
  const plain: { key: string; value: unknown }[] = [{ key: "stripe.supporterPriceId", value: supporterPrice }, { key: "streamer.matrixId", value: STAFF }];
  if (tiers !== undefined) plain.push({ key: "billing.tiers", value: typeof tiers === "string" ? tiers : JSON.stringify(tiers) });
  const r = createInstanceReader({
    env: () => ({}), queryPlain: async () => plain, fetchSecrets: async () => ({ values: {} }),
    queryChainBuilt: async () => false, now: () => Date.now(), log: quiet,
  });
  assert.equal(await r.load(), true);
  R.__instanceReader = r;
}

const ALL = [...PERKS];
const TWO = [
  { id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ["badge", "chat"], hidden: false },
  { id: "t_gold", name: "Gold", priceId: "price_gold", badgeId: 42, perks: ALL, hidden: false },
];
const fan = "@tier-fan:site.test";

test("one tier configured (or none): exactly today's Supporter, every perk, the Supporter price", async () => {
  for (const value of [undefined, "not json", "[]", JSON.stringify([{ id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ALL, hidden: false }])]) {
    await setTiers(value);
    const list = tierList();
    assert.equal(list.length, 1, `value ${String(value)}`);
    assert.equal(list[0]!.slug, "supporter");
    assert.equal(list[0]!.priceId, "price_supporter", "Supporter's price falls to stripe.supporterPriceId");
    assert.equal(tierByPriceId("price_supporter")?.slug, "supporter");
    for (const p of PERKS) assert.equal(hasPerk(fan, "supporter", p), true, p);
    for (const p of PERKS) assert.equal(hasPerk(fan, null, p), false, `no tier, no ${p}`);
  }
});

test("each gate answers by perk: a tier without perk X is refused X, staff keep every perk", async () => {
  await setTiers(TWO);
  assert.equal(hasPerk(fan, "supporter", "chat"), true);
  for (const p of ["polls", "rooms", "automodSkip"] as const) {
    assert.equal(hasPerk(fan, "supporter", p), false, `Supporter here has no ${p}`);
    assert.equal(hasPerk(fan, "t_gold", p), true);
  }
  assert.deepEqual(tiersWithPerk("polls"), ["t_gold"]);
  assert.deepEqual(tiersWithPerk("badge"), ["supporter", "t_gold"]);
  for (const p of PERKS) assert.equal(hasPerk(STAFF, null, p), true, `staff keep ${p}, however the tiers are set`);
});

test("two holdings at two tiers give the higher; a gift gives Supporter and never lowers a paid tier", async () => {
  await setTiers(TWO);
  assert.equal(highestTier(["supporter", "t_gold"]), "t_gold");
  assert.equal(highestTier(["t_gold", "supporter"]), "t_gold");
  assert.equal(highestTier([null, "supporter"]), "supporter");
  assert.equal(highestTier(["t_gone", null]), null, "a tier not in the list gives nothing");
});

test("a moved, renamed or hidden tier loses nobody: holdings point at the id", async () => {
  await setTiers([{ ...TWO[1], name: "Platinum", hidden: true }, TWO[0]]);
  assert.equal(isTierId("t_gold"), true, "hidden is still a tier: its holders keep it");
  assert.equal(tierById("t_gold")?.name, "Platinum");
  assert.equal(highestTier(["supporter", "t_gold"]), "supporter", "rank = list position: Supporter now ranks above");
  assert.equal(tierHasPerk("t_gold", "polls"), true);
  assert.equal(isTierId("toString"), false, "an inherited name is not a tier");
  assert.equal(tierById("constructor"), null);
});

test("name color is no tick: it is open to everyone, so a stored one is dropped on read", () => {
  assert.ok(!(PERKS as readonly string[]).includes("nameColor"));
  assert.deepEqual(parseTierList(JSON.stringify([{ ...TWO[0], perks: ["badge", "nameColor"] }]))[0]!.perks, ["badge"]);
});

test("a save is refused for a list the readers cannot use", () => {
  assert.equal(tierListProblem(JSON.stringify(TWO)), null);
  assert.ok(tierListProblem("{"));
  assert.ok(tierListProblem("[]"));
  assert.ok(tierListProblem(JSON.stringify([TWO[1]])), "Supporter is always there: gifts give it");
  assert.ok(tierListProblem(JSON.stringify([TWO[0], TWO[0]])), "two tiers, one id");
  assert.ok(tierListProblem(JSON.stringify([TWO[0], { ...TWO[1], id: "t_two" }, TWO[1]])), "two tiers, one price");
  assert.ok(tierListProblem(JSON.stringify([TWO[0], { ...TWO[1], priceId: "prod_x" }])), "a product id is not a price");
  // The reader keeps the good entries of a hand-made value and Supporter in front when it is missing.
  assert.deepEqual(parseTierList(JSON.stringify([TWO[1], { id: "Bad Id", name: "x" }])).map((t) => t.id), ["supporter", "t_gold"]);
});

test("the warning: a higher tier that unlocks less than a lower one", () => {
  assert.deepEqual(lessThanBelow(parseTierList(JSON.stringify(TWO))), []);
  const w = lessThanBelow(parseTierList(JSON.stringify([TWO[0], { ...TWO[1], perks: ["badge"] }])));
  assert.deepEqual(w, [{ lower: "supporter", higher: "t_gold", perks: ["chat"] }]);
  const id = mintTierId(["supporter", "t_gold"]);
  assert.match(id, /^t_[a-z0-9]+$/);
});

test("badges by tier: a tier without the badge perk wears none; a tier's own badge is its own and the ones above", async () => {
  const tiers = [
    { slug: "supporter", badgeId: null, perks: ["chat"] },
    { slug: "t_silver", badgeId: 41, perks: ["badge"] },
    { slug: "t_gold", badgeId: 42, perks: ["badge"] },
  ];
  const snap = {
    cat: [{ id: 7, name: "Subscriber", image_url: "", is_subscriber: true, is_mod: false, unlock_criteria: null }],
    subs: [{ matrix_id: "@s:site.test", tier: "t_silver" }, { matrix_id: "@g:site.test", tier: "t_gold" }, { matrix_id: "@g:site.test", tier: "supporter" }],
    gifts: [{ matrix_id: "@gift:site.test" }],
  };
  const wear = badgeWear(snap, new Set(["@staff:site.test"]), tiers);
  assert.deepEqual([...wear("@gift:site.test").masked].sort(), [41, 42, 7], "Supporter here has no badge perk: a gift wears none");
  assert.equal(wear("@gift:site.test").slot, false);
  assert.deepEqual([...wear("@s:site.test").masked], [42], "Silver may not wear Gold's badge");
  assert.deepEqual([...wear("@g:site.test").masked], [], "Gold (the higher of two records) wears its own, Silver's and the Subscriber badge");
  assert.equal(wear("@g:site.test").slot, true);
  assert.deepEqual([...wear("@staff:site.test").masked], []);
  assert.deepEqual([...wear("@stranger:site.test").masked].sort(), [41, 42, 7]);
});
