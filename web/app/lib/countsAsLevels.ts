// The outside levels a linked account can hold a site tier by (`money.countsAs`, the Admin Panel's
// "Counts as" table), and the site tier each counts as. Pure: the panel and the server's adapter
// (subscriptions/platformSubs.ts) read the table through this one file.
//
// What a platform tells us decides which rows can name a tier:
//   • Twitch reports a Prime sub as Tier 1 and says nothing more, so `prime` is never read here;
//   • YouTube's member badge shows months, never the level, so a member counts as the LOWEST-priced
//     level of the table (`member`), and the other levels' tiers are not read.

export type PlatformProvider = "twitch" | "kick" | "youtube";
export const PLATFORM_PROVIDERS: readonly PlatformProvider[] = ["twitch", "kick", "youtube"];

/** Per platform: the level a record holds (its `provider_status`) → the site tier it counts as. */
export type PlatformLevels = Record<PlatformProvider, Record<string, string | null>>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The name of the lowest-priced level (the first of equals), or null with none. A level with no
 *  usable price is at $4.99, as the money side prices it (stream-api/economics.js). */
export function lowestLevel(levels: Readonly<Record<string, unknown>>): string | null {
  const price = (name: string) => { const usd = obj(levels[name]).usd; return typeof usd === "number" && Number.isFinite(usd) && usd > 0 ? usd : 4.99; };
  let best: string | null = null;
  for (const name of Object.keys(levels)) if (best === null || price(name) < price(best)) best = name;
  return best;
}

/** The table's answer for every level a platform can report; a tier that is not in `tierIds`
 *  (deleted, or never one) is null — Nothing. */
export function platformLevels(raw: unknown, tierIds: readonly string[]): PlatformLevels {
  let value = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { value = null; } }
  const levelsOf = (p: PlatformProvider) => obj(obj(obj(value)[p]).levels);
  const tierOf = (row: unknown) => {
    const t = obj(row).tier;
    return typeof t === "string" && tierIds.includes(t) ? t : null;
  };
  const tw = levelsOf("twitch");
  const yt = levelsOf("youtube");
  const low = lowestLevel(yt);
  return {
    twitch: { tier1: tierOf(tw.tier1), tier2: tierOf(tw.tier2), tier3: tierOf(tw.tier3) },
    kick: { sub: tierOf(levelsOf("kick").sub) },
    youtube: { member: low === null ? null : tierOf(yt[low]) },
  };
}

/** Does any level of this platform count as a tier? */
export const platformCounts = (levels: PlatformLevels, p: PlatformProvider): boolean =>
  Object.values(levels[p]).some((t) => t !== null);
