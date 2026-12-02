// Which platform links a VIEWER may make. Pure.
//
// Every YouTube Data scope that identifies a channel is sensitive: a viewer link would bring
// Google's "unverified app" screen and count toward an unverified app's lifetime cap of 100
// accounts. So the viewer "link YouTube" button exists only on a site built WITH the owner
// plugin, and only while YouTube is switched on. A public install reads YouTube chat without any
// Google sign-in.
//
// Discord (ADR 0158): the link's whole point is the join to the bridge's account for the person,
// which the site can read only through the bridge's door. Where it cannot (a bundle install, whose
// bridge sits beside the site with no door, until the host read is built), the button is not offered
// at all, rather than promising "a ban covers both" that would not happen (task 70 F4).

export function viewerLinkAllowed(platform: string, install: { ownerPlugin: boolean; youtubeOn: boolean; discordJoins?: boolean }): boolean {
  if (platform === "discord") return install.discordJoins === true;
  if (platform !== "youtube") return true;
  return install.ownerPlugin && install.youtubeOn;
}
