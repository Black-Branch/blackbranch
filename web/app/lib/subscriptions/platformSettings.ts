// The install's "Counts as" table for Twitch, Kick and YouTube, read at call time like every setting
// (patreonSettings.ts is Patreon's). A platform whose levels all count as Nothing is a source of
// nothing, at once, for everyone.
import { instanceResolve } from "../instanceConfigServer.ts";
import { platformCounts, platformLevels, type PlatformLevels, type PlatformProvider } from "../countsAsLevels.ts";
import { parseTierList } from "../tierList.ts";

export function platformLevelsNow(): PlatformLevels {
  return platformLevels(instanceResolve("money.countsAs").value, parseTierList(instanceResolve("billing.tiers").value).map((t) => t.id));
}

export function platformCountsNow(p: PlatformProvider): boolean {
  return platformCounts(platformLevelsNow(), p);
}
