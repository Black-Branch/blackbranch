// YouTube video-id parsing — one implementation, used by the OG/link-preview
// scraper and by the community loop-video playlist.
//
// This is the VIDEO id space. It is not interchangeable with the CHANNEL id
// space (`UC…`, 24 chars) that site.community_embeds.youtube_channel_id holds,
// and mixing the two is an easy mistake. Anything named `videoId` here is a
// watch id; channels are resolved separately in api/mod/embed/route.ts.

/**
 * The video id inside a YouTube URL, or null.
 *
 * Length is checked loosely (6–15) rather than pinned at 11: 11 is what YouTube
 * currently issues, but it has never been promised, and a hard check would fail
 * closed on the day it changes.
 */
export function youtubeVideoIdFromUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const h = youtubeHost(u.hostname);
    let id: string | null = null;
    if (h === "youtu.be") {
      id = u.pathname.slice(1).split("/")[0] || null;
    } else if (h) {
      if (u.pathname === "/watch") id = u.searchParams.get("v");
      else {
        // /live/<id> is what YouTube's Share button gives for a live stream and its VOD (task 84,
        // k: "it doesn't allow live vod URLs to be pasted").
        const m = u.pathname.match(/^\/(?:shorts|embed|v|live)\/([^/?#]+)/);
        if (m) id = m[1] ?? null;
      }
    }
    return id && ID_SHAPE.test(id) ? id : null;
  } catch {
    return null;
  }
}

const ID_SHAPE = /^[A-Za-z0-9_-]{6,15}$/;
/** The YouTube host a person copies a link from, normalised ("youtube.com" for www./m./music.
 *  and the no-cookie embed host, "youtu.be" for the short host), or null for any other host. */
function youtubeHost(hostname: string): "youtube.com" | "youtu.be" | null {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "youtu.be" || h === "www.youtu.be") return "youtu.be";
  if (/^(?:(?:www|m|music)\.)?youtube\.com$/.test(h) || /^(?:www\.)?youtube-nocookie\.com$/.test(h)) return "youtube.com";
  return null;
}

/**
 * Accepts what a mod would actually paste: a full URL (any form a person copies — watch, youtu.be,
 * /live/, /shorts/, /embed/, with t=/si= or other parameters, www./m./music. hosts, with or
 * without https://), or a bare video id.
 *
 * A bare string is only taken as an id when it is EXACTLY id-shaped. Being
 * lenient here would turn a mistyped URL, a channel handle, or a whole sentence
 * into a "video id" that silently yields a dead embed in the rotation.
 */
export function parseYoutubeVideoId(input: string): string | null {
  const r = parseYoutubeLink(input);
  return "id" in r ? r.id : null;
}

/** The fixed sentences a refused link gets (never the input echoed back).
 *  @test-only fallbackPlaylist.test.ts pins each case's sentence; parseYoutubeLink in this file is the reader */
export const YOUTUBE_LINK_REFUSAL = {
  empty: "Paste a YouTube link or a video id.",
  notYouTube: "That link isn't from YouTube. Paste a YouTube video link or its id.",
  noVideo: "That YouTube link doesn't point at one video. Open the video and copy its link.",
} as const;

/** The ONE reading of a pasted YouTube link: its video id, or the plain sentence saying why not. */
export function parseYoutubeLink(input: string): { id: string } | { error: string } {
  const s = input.trim();
  if (!s) return { error: YOUTUBE_LINK_REFUSAL.empty };
  if (ID_SHAPE.test(s) && !s.includes(".")) return { id: s };
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`); } catch { return { error: YOUTUBE_LINK_REFUSAL.notYouTube }; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !youtubeHost(u.hostname)) return { error: YOUTUBE_LINK_REFUSAL.notYouTube };
  const id = youtubeVideoIdFromUrl(u.href);
  return id ? { id } : { error: YOUTUBE_LINK_REFUSAL.noVideo };
}
