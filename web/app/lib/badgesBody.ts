// The badge map /api/badges answers with, built from the badge snapshot — ONE builder, used by the
// route and by the stream page's server render (which hands the rows it seeds their badges, so the
// first paint already carries them: task 65 follow-up, a row's badges arriving after load pushed its
// text onto a second line). Pure: the caller passes the snapshot, the viewer and the staff set.
import { MAX_SLOTS, shapeBadgeUserState, type BadgeUserState } from "./badgeSlots.ts";
import { publicBadgeImageUrl, badgeImageAspect } from "./badgeImage.ts";
import type { BadgeSnapshot } from "./badgeCache.ts";
import { badgeWear } from "./publicBadges.ts";

export type BadgeCatalogEntry = {
  id: number; name: string; imageUrl: string; isSubscriber: boolean; isMod: boolean;
  coinPrice: number | null;
  /** width / height from the stored image's own header; null when it does not say (an outside URL). */
  ar: number | null;
};
export type BadgesBody = {
  catalog: BadgeCatalogEntry[];
  subscriberBadgeId: number | null;
  modBadgeId: number | null;
  maxSlots: number;
  perUser: Record<string, BadgeUserState>;
};

export function buildBadgesBody(snap: BadgeSnapshot, o: { me: string | null; staff: Set<string> }): BadgesBody {
  const { cat, slots, unlocks, mods, subs, gifts } = snap;
  const catalog = cat.map((d) => ({
    id: Number(d.id), name: d.name, imageUrl: publicBadgeImageUrl(Number(d.id), d.image_url),
    isSubscriber: !!d.is_subscriber, isMod: !!d.is_mod,
    coinPrice:
      d.unlock_criteria?.type === "coin" && Number(d.unlock_criteria.price) > 0
        ? Math.round(Number(d.unlock_criteria.price))
        : null,
    ar: badgeImageAspect(d.image_url),
  }));
  const subscriberBadgeId = catalog.find((c) => c.isSubscriber)?.id ?? null;
  const modBadgeId = catalog.find((c) => c.isMod)?.id ?? null;

  // Staff count as entitled even without a sub row (the sub badge is a staff perk).
  const entitled = new Set<string>(o.staff);
  for (const r of subs) if (r.matrix_id) entitled.add(r.matrix_id);
  for (const r of gifts) if (r.matrix_id) entitled.add(r.matrix_id);

  // Staff wear their own badges, not the mod badge.
  const modSet = new Set(mods.map((r) => r.matrix_id).filter((id) => !o.staff.has(id)));
  const unlockedBy: Record<string, number[]> = {};
  for (const r of unlocks) (unlockedBy[r.matrix_id] ??= []).push(Number(r.badge_id));

  const slotRow: Record<string, { base: number; equipped: (number | null)[] }> = {};
  for (const r of slots) {
    slotRow[r.matrix_id] = {
      base: Number(r.base_slots) || 0,
      equipped: (r.equipped ?? []).map((x) => (x == null ? null : Number(x))),
    };
  }

  const ids = new Set<string>([
    ...modSet, ...entitled, ...Object.keys(unlockedBy), ...Object.keys(slotRow),
  ]);
  // The slot and the gated badges each person's tier allows (publicBadges.ts, the one place).
  const wear = badgeWear(snap, o.staff);

  const perUser: Record<string, BadgeUserState> = {};
  for (const mid of ids) {
    const base = slotRow[mid]?.base ?? 0;
    const w = wear(mid);
    const shaped = shapeBadgeUserState({
      isSelf: mid === o.me,
      ownedSlotCount: Math.min(MAX_SLOTS, base + (w.slot ? 1 : 0)),
      equipped: slotRow[mid]?.equipped ?? [],
      unlocked: unlockedBy[mid] ?? [],
      isMod: modSet.has(mid),
      // The mask is the person's own: every badge in it is hidden.
      entitled: false,
      subscriberBadgeIds: w.masked,
    });
    if (shaped) perUser[mid] = shaped;
  }
  return { catalog, subscriberBadgeId, modBadgeId, maxSlots: MAX_SLOTS, perUser };
}

/** The part of the map a page's first paint needs: the whole catalog, and only the people named
 *  (the seeded rows' authors and the viewer) — never everyone's slots in every page. */
export function badgesSeed(body: BadgesBody, people: Iterable<string | null | undefined>): BadgesBody {
  const perUser: Record<string, BadgeUserState> = {};
  for (const id of people) if (id && body.perUser[id]) perUser[id] = body.perUser[id]!;
  return { ...body, perUser };
}
