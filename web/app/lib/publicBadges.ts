// What chat shows of a person's badges, to someone who is not them — the same answer GET
// /api/badges gives in `perUser` (entitlement = staff, an active subscription or an unexpired
// gift; staff never get the automatic mod badge; shapeBadgeUserState masks the rest). For the
// routes that must hand out a person's badges WITHOUT handing out their Matrix id (the credit
// overlay) and for the presence directory's supporter flag.
//
// Tiers (tiers.ts): a person's tier is the highest their records (and a gift: Supporter) give.
// The extra badge slot and the subscriber badges need that tier to carry the `badge` perk; a
// tier's own badge is worn by that tier and the ones above it, the Subscriber badge by any tier
// with the perk. Staff keep every perk. badgeWear is the one place this is decided.
import type { BadgeSnapshot } from "./badgeCache.ts";
import { shapeBadgeUserState, MAX_SLOTS, type BadgeUserState } from "./badgeSlots.ts";
import { highestTier, tierList } from "./tiers.ts";
import { SUPPORTER_ID } from "./tierList.ts";

type Snap = Pick<BadgeSnapshot, "cat" | "slots" | "mods" | "subs" | "gifts">;
type TierBadge = { slug: string; badgeId: number | null; perks: readonly string[] };

/** Staff + every active subscription + every unexpired gift: who holds any tier. */
export function entitledSet(snap: Pick<Snap, "subs" | "gifts">, staff: ReadonlySet<string>): Set<string> {
  const entitled = new Set<string>(staff);
  for (const r of snap.subs) if (r.matrix_id) entitled.add(r.matrix_id);
  for (const r of snap.gifts) if (r.matrix_id) entitled.add(r.matrix_id);
  return entitled;
}

/** The badges only a tier's holders may wear: the flagged Subscriber badges and every tier's own. */
export function subscriberBadgeIds(snap: Pick<Snap, "cat">, tiers: readonly TierBadge[] = tierList()): Set<number> {
  const ids = new Set(snap.cat.filter((d) => d.is_subscriber).map((d) => Number(d.id)));
  for (const t of tiers) if (t.badgeId != null) ids.add(t.badgeId);
  return ids;
}

export type BadgeWear = {
  /** The tier gives the extra slot (and the Subscriber badge). */
  slot: boolean;
  /** The gated badges this person may not wear now. */
  masked: ReadonlySet<number>;
};

/** Per person: the slot and the badges their tier lets them wear. */
export function badgeWear(snap: Pick<Snap, "cat" | "subs" | "gifts">, staff: ReadonlySet<string>, tiers: readonly TierBadge[] = tierList()): (id: string) => BadgeWear {
  const order = tiers.map((t) => t.slug);
  const tierOf = new Map<string, string>();
  const hold = (id: string | null, tier: string | null | undefined) => {
    if (!id) return;
    const best = highestTier([tierOf.get(id), tier], order);
    if (best) tierOf.set(id, best);
  };
  // An entitling record always names its tier (the fragment requires it); a row read without one
  // is the one tier an install had before tiers were settings.
  for (const r of snap.subs) hold(r.matrix_id, r.tier ?? SUPPORTER_ID);
  for (const r of snap.gifts) hold(r.matrix_id, SUPPORTER_ID);
  const gated = subscriberBadgeIds(snap, tiers);
  const flagged = new Set(snap.cat.filter((d) => d.is_subscriber).map((d) => Number(d.id)));
  const none: ReadonlySet<number> = new Set();
  return (id) => {
    if (staff.has(id)) return { slot: true, masked: none };
    const rank = order.indexOf(tierOf.get(id) ?? "");
    if (rank < 0 || !tiers[rank]!.perks.includes("badge")) return { slot: false, masked: gated };
    const allowed = new Set(flagged);
    for (let i = 0; i <= rank; i++) if (tiers[i]!.badgeId != null) allowed.add(tiers[i]!.badgeId!);
    return { slot: true, masked: new Set([...gated].filter((b) => !allowed.has(b))) };
  };
}

/** The public badge state of each of `ids` that renders anything (absent = nothing to show). */
export function publicBadgeStates(snap: Snap, staff: ReadonlySet<string>, ids: Iterable<string>): Map<string, BadgeUserState> {
  const wear = badgeWear(snap, staff);
  const mods = new Set(snap.mods.map((r) => r.matrix_id).filter((id) => !staff.has(id)));
  const slots = new Map(snap.slots.map((s) => [s.matrix_id, s]));
  const out = new Map<string, BadgeUserState>();
  for (const id of ids) {
    const s = slots.get(id);
    const w = wear(id);
    const shaped = shapeBadgeUserState({
      isSelf: false,
      ownedSlotCount: Math.min(MAX_SLOTS, (Number(s?.base_slots) || 0) + (w.slot ? 1 : 0)),
      equipped: (s?.equipped ?? []).map((x) => (x == null ? null : Number(x))),
      // The mask is the person's own (badgeWear): every badge in it is hidden.
      unlocked: [], isMod: mods.has(id), entitled: false, subscriberBadgeIds: w.masked,
    });
    if (shaped) out.set(id, shaped);
  }
  return out;
}
