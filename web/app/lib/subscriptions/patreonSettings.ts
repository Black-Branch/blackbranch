// The install's Patreon settings, read at call time like every setting (task 71).
//   configured — the client and the creator's token are set: patrons can link (their payments are
//                then credited to them) and memberships can be read.
//   perks on   — configured AND the streamer mapped at least one Patreon tier to a site tier. Off by
//                default: an empty map makes Patreon a source of nothing, at once, for everyone.
import { instanceResolve, instanceString } from "../instanceConfigServer.ts";
import { parsePatreonTierMap, type PatreonTierMap } from "./patreonRecords.ts";

export function patreonConfigured(): boolean {
  return Boolean(instanceString("patreon.clientId") && instanceString("patreon.clientSecret") && instanceString("patreon.creatorRefreshToken"));
}

/** The streamer's map, checked (patreonRecords.ts parsePatreonTierMap). */
export function patreonTierMap(): PatreonTierMap {
  return parsePatreonTierMap(instanceResolve("patreon.tierMap").value);
}

/** Does a Patreon membership give anything here right now? */
export function patreonPerksOn(): boolean {
  return patreonConfigured() && Object.keys(patreonTierMap()).length > 0;
}
