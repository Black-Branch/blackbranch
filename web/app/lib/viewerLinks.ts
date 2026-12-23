// The live answer of viewerLinkPolicy for this install. SERVER ONLY (it reads the owner seam).
import { ownerPluginInstalled } from "./plugins/installed";
import { instanceBool, instanceString } from "./instanceConfigServer";
import { viewerLinkAllowed } from "./viewerLinkPolicy";
import { getConfiguredPlatforms } from "./platformOAuth";
import { doorConfigNow } from "./community/desiredServer";

/** Can the site read which bridged account is whose (the bridge's door is set up and usable)? Only
 *  then does a Discord link join anything (ADR 0158); a bundle install has no door. */
export function discordJoinsReadable(): boolean {
  const c = doorConfigNow();
  return c !== null && c !== "bad";
}

export function viewerMayLink(platform: string): boolean {
  return viewerLinkAllowed(platform, { ownerPlugin: ownerPluginInstalled(), youtubeOn: instanceBool("modules.youtube"), discordJoins: discordJoinsReadable() });
}

/** Can a stream.place account be linked here? Once the streamer's own is set: a linked person's chat
 *  copies go to it. (The key the link needs is the site's own, atprotoClientKey.ts.) */
export function streamplaceLinkable(): boolean {
  return !!instanceString("platform.streamplace.did");
}

/** The platforms a viewer can link on this install — the Linked accounts list, and the link
 *  reminder's "is there anything to link" (an install with none never offers it). */
export function linkablePlatforms(): string[] {
  const configured: string[] = getConfiguredPlatforms().filter((p) => viewerMayLink(p));
  if (streamplaceLinkable()) configured.push("streamplace");
  return configured;
}
