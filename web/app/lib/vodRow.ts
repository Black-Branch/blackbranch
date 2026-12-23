// What a past-stream row shows besides its words: its still and the platforms holding a recording.
// One rule for every list of past streams (the Past streams list, Home's Latest VODs).
//
// `.ts` extensions on imports: exercised under `node --test`.
import type { PiecePlatform } from "./pastStreamTimeline.ts";
import type { Vod } from "./vods.ts";

/** The row's still: YouTube's own for its YouTube recording (i.ytimg.com serves mqdefault, 320×180,
 *  for any public video: no API call). A stream of the site's own has one only when YouTube recorded
 *  it; a PeerTube or Twitch recording's still is not known without asking that platform, so none. */
export function vodStill(v: Vod): string | null {
  const id = v.streamId ? v.youtubeId : v.id;
  return id ? `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg` : null;
}

/** The platforms holding a recording of the row's stream; the playlist's own row is a YouTube video. */
export function vodPlatforms(v: Vod): readonly PiecePlatform[] {
  return v.streamId ? (v.platforms ?? []) : ["youtube"];
}
