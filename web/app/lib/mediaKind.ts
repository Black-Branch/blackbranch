// The one-word label a preview shows for a media message (reply quote, thread
// chip, threads list). Every site calls this so the set of kinds lives once.

import { isPollStartType } from "./pollStart.ts";
import { matrixGif } from "./matrixGif.ts";

/** `content` given (a one-line preview): a GIF sent from the site's picker is named by its
 *  bracketed title, as the live chat's line names it ("[Wave GIF by …]"), never its address. */
export function mediaKindLabel(evType: string, msgtype: unknown, content?: Record<string, unknown>): string | null {
  if (content) {
    const gif = matrixGif(content);
    if (gif) return gif.title;
  }
  if (evType === "m.sticker") return "📷 Image";
  if (isPollStartType(evType)) return "📊 Poll";
  switch (msgtype) {
    case "m.image": return "📷 Image";
    case "m.video": return "🎬 Video";
    case "m.audio": return "🎵 Audio";
    case "m.file": return "📎 File";
    default: return null;
  }
}
