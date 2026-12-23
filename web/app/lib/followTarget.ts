// Where a followers-only refusal's Follow button goes. Server-side: read from the install's settings.
// The server's send adds it to the refusal itself (platformChat.ts); a copy handed to the browser
// carries it in the instruction (twitchSend.ts), and the same rule attaches it there
// (sendDelivery.ts withFollow).

import { instanceString } from "@/app/lib/instanceConfigServer";
import type { FollowTarget } from "@/app/lib/sendDelivery";

/**
 * The channel page a followers-only refusal's Follow button opens, from the install's settings
 * (a relay's own channel when the line went to one), and the streamer's name for the sentence —
 * the home channel only. None when the channel is not configured.
 */
export function followTarget(platform: string, target?: { twitchLogin?: string; kickSlug?: string }): FollowTarget | null {
  const name = instanceString("streamer.displayName") ?? undefined;
  if (platform === "kick") {
    const relay = target?.kickSlug;
    const slug = relay ?? instanceString("platform.kick.slug");
    return slug ? { url: `https://kick.com/${encodeURIComponent(slug)}`, ...(name && !relay ? { name } : {}) } : null;
  }
  if (platform === "twitch") {
    const relay = target?.twitchLogin;
    const login = relay ?? instanceString("platform.twitch.channel");
    return login ? { url: `https://www.twitch.tv/${encodeURIComponent(login)}`, ...(name && !relay ? { name } : {}) } : null;
  }
  return null;
}
