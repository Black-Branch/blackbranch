// Whether a forum message's sender LOOKS like this site's Discord bridge on our own server — what
// the Forums tab uses to choose, signed out, between showing a picture and its "Sign in to see it"
// box. It decides only what the page tries to load: the SERVER's decision is
// bridgeNamespace.ts bridgeTrust() (a matcher built from the user pattern the bridge's registration
// reports exclusive, or nothing), and a picture this predicate guesses wrong about simply does not
// load. Unlike `isDiscordGhost` (how a row looks, any server) it requires our server name exactly.
//
// `.ts` relative imports: node --test loads this module (dockState.ts says why).
import { isDiscordGhost } from "./discordSender.ts";

export function isTrustedBridgeAccount(userId: string, serverName: string): boolean {
  if (typeof userId !== "string" || !serverName) return false;
  const colon = userId.indexOf(":");
  if (colon < 0 || userId.slice(colon + 1) !== serverName) return false;
  return isDiscordGhost(userId);
}
