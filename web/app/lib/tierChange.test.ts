// Change tier against a fake Stripe that records what it was asked: a move up asks Stripe to apply
// the new price only once the difference is paid, a move down is a schedule that starts at the
// period's end, and nothing here ever writes a tier (the webhook's reconcile does, from the price).
// The same two moves ran once against Stripe's test mode on a test clock (the batch report).
import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { createTierChange } from "./tierChange.ts";
import type { Tier } from "./tiers.ts";

const END = 1_800_000_000;
const tier = (slug: string, rank: number, priceId: string | undefined, hidden = false): Tier =>
  ({ slug, name: slug, rank, priceId, badgeId: null, perks: [], hidden });
const TIERS = [tier("supporter", 1, "price_low"), tier("t_gold", 2, "price_high"), tier("t_old", 3, "price_old", true)];

function fake(over: Partial<{ status: string; price: string; pending: boolean; schedule: string | null; payFails: boolean; renewalOff: boolean }> = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const s = { status: "active", price: "price_low", pending: false, schedule: null as string | null, payFails: false, renewalOff: false, ...over };
  const sub = () => ({
    id: "sub_1", status: s.status, schedule: s.schedule, pending_update: s.pending ? { expires_at: END } : null,
    cancel_at_period_end: s.renewalOff, cancel_at: null,
    items: { data: [{ id: "si_1", price: { id: s.price }, current_period_end: END }] },
  });
  const stripe = {
    subscriptions: {
      retrieve: async () => sub(),
      update: async (_id: string, args: { items: { price: string }[] }) => {
        calls.push({ op: "update", args });
        if (s.payFails) s.pending = true; else s.price = args.items[0]!.price;
        return { ...sub(), latest_invoice: { hosted_invoice_url: "https://invoice.example/pay" } };
      },
    },
    subscriptionSchedules: {
      create: async (args: unknown) => { calls.push({ op: "schedule.create", args }); s.schedule = "sub_sched_1"; return { id: "sub_sched_1", current_phase: { start_date: END - 30 * 86400, end_date: END }, phases: [{ start_date: END - 30 * 86400, end_date: END, items: [{ price: s.price }] }] }; },
      retrieve: async () => ({ id: "sub_sched_1", current_phase: { start_date: END - 30 * 86400, end_date: END }, phases: [{ start_date: END - 30 * 86400, end_date: END, items: [{ price: s.price }] }, { start_date: END, end_date: END + 30 * 86400, items: [{ price: "price_low" }] }] }),
      update: async (_id: string, args: unknown) => { calls.push({ op: "schedule.update", args }); return {}; },
      release: async () => { calls.push({ op: "schedule.release", args: null }); s.schedule = null; return {}; },
    },
  } as unknown as Stripe;
  const tc = createTierChange({ stripe: () => stripe, subscriptionOf: async (m) => (m === "@nobody:site.test" ? null : "sub_1"), tiers: () => TIERS });
  return { tc, calls, s };
}

test("a move up asks Stripe for the difference now and the new price only once it is paid", async () => {
  const { tc, calls } = fake();
  assert.deepEqual(await tc.changeTier("@fan:site.test", "t_gold"), { ok: true, kind: "up", applied: true, payUrl: null });
  const update = calls.find((c) => c.op === "update")!.args as Record<string, unknown>;
  assert.deepEqual(update.items, [{ id: "si_1", price: "price_high" }]);
  assert.equal(update.proration_behavior, "always_invoice");
  assert.equal(update.payment_behavior, "pending_if_incomplete");
});

test("a move up before payment gives nothing more: the price stays, the person is sent to pay, a second try is refused", async () => {
  const { tc, s } = fake({ payFails: true });
  assert.deepEqual(await tc.changeTier("@fan:site.test", "t_gold"), { ok: true, kind: "up", applied: false, payUrl: "https://invoice.example/pay" });
  assert.equal(s.price, "price_low", "the subscription keeps the price paid for, so the reconcile keeps the tier");
  assert.deepEqual(await tc.changeTier("@fan:site.test", "t_gold"), { ok: false, status: 409, error: "change_pending" });
});

test("a move down holds the tier to the period's end, then the lower price", async () => {
  const { tc, calls } = fake({ price: "price_high" });
  assert.deepEqual(await tc.changeTier("@fan:site.test", "supporter"), { ok: true, kind: "down", at: new Date(END * 1000).toISOString() });
  assert.ok(!calls.some((c) => c.op === "update"), "the subscription's price is not touched now");
  const phases = (calls.find((c) => c.op === "schedule.update")!.args as { phases: { items: { price: string }[]; end_date?: number; proration_behavior: string }[]; end_behavior: string });
  assert.equal(phases.end_behavior, "release");
  assert.equal(phases.phases[0]!.items[0]!.price, "price_high");
  assert.equal(phases.phases[0]!.end_date, END);
  assert.equal(phases.phases[1]!.items[0]!.price, "price_low");
  assert.ok(phases.phases.every((p) => p.proration_behavior === "none"), "no credit and no charge for a move down");
  assert.deepEqual(await tc.cardTier("@fan:site.test"), { tier: "t_gold", next: { tier: "supporter", at: new Date(END * 1000).toISOString() } });
});

test("choosing the tier you are at drops a waiting move down; moving up drops it once the move up is asked", async () => {
  const a = fake({ price: "price_high", schedule: "sub_sched_1" });
  assert.deepEqual(await a.tc.changeTier("@fan:site.test", "t_gold"), { ok: true, kind: "kept" });
  assert.deepEqual(a.calls.map((c) => c.op), ["schedule.release"]);
  const b = fake({ price: "price_low", schedule: "sub_sched_1" });
  await b.tc.changeTier("@fan:site.test", "t_gold");
  assert.deepEqual(b.calls.map((c) => c.op), ["update", "schedule.release"]);
});

test("renewal switched off: Change tier is refused and not offered", async () => {
  const f = fake({ renewalOff: true });
  assert.deepEqual(await f.tc.changeTier("@fan:site.test", "t_gold"), { ok: false, status: 409, error: "renewal_off" });
  assert.deepEqual(f.calls, []);
  assert.equal(await f.tc.cardTier("@fan:site.test"), null, "no card tier = the Support window shows no Change tier");
});

test("a move up Stripe refuses leaves a waiting move down standing", async () => {
  const f = fake({ price: "price_low", schedule: "sub_sched_1" });
  const refused = createTierChange({
    stripe: () => ({
      subscriptions: {
        retrieve: async () => ({ id: "sub_1", status: "active", schedule: "sub_sched_1", pending_update: null, items: { data: [{ id: "si_1", price: { id: "price_low" }, current_period_end: END }] } }),
        update: async () => { throw new Error("card_declined"); },
      },
      subscriptionSchedules: { release: async () => { f.calls.push({ op: "schedule.release", args: null }); return {}; } },
    }) as unknown as Stripe,
    subscriptionOf: async () => "sub_1", tiers: () => TIERS,
  });
  await assert.rejects(refused.changeTier("@fan:site.test", "t_gold"));
  assert.deepEqual(f.calls, [], "the schedule was released");
});

test("refusals: a trial, a hidden tier, an unknown tier, no subscription", async () => {
  assert.deepEqual(await fake({ status: "trialing" }).tc.changeTier("@fan:site.test", "t_gold"), { ok: false, status: 409, error: "trialing" },
    "a trial at one tier is never moved: the trial is not a payment");
  assert.deepEqual(await fake().tc.changeTier("@fan:site.test", "t_old"), { ok: false, status: 400, error: "bad_tier" });
  assert.deepEqual(await fake().tc.changeTier("@fan:site.test", "toString"), { ok: false, status: 400, error: "bad_tier" });
  assert.deepEqual(await fake().tc.changeTier("@nobody:site.test", "t_gold"), { ok: false, status: 404, error: "no_subscription" });
});
