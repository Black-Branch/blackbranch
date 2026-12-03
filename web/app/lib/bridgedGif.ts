// A Discord GIF that the bridge sent as a link.
//
// Out Of Your Element (3.8.3, message-to-event.js, its Klipy branch; the same shape as 3.7, and since
// 3.8 only while the Discord server's link previews are on in the bridge, its default: with them off
// the GIF arrives as an ordinary link and is shown as one) never uploads a GIF picked in
// Discord's picker: it sends an m.text whose body is `[GIF] <title> <direct media url>` and whose
// formatted_body is `<blockquote>➿ <a href="<url>"><title></a></blockquote>` (no title: the bare
// url in both). Shown as written that is a bare link, because an .mp4 has no page tags to unfurl.
// This recognises exactly that shape — from a bridge ghost only (anyone can write the markup), on
// a host in GIF_HOSTS, for a media file — so the row can show the GIF itself. The file is fetched
// by the site (app/api/matrix/media/gif/route.ts, gifRelay.ts), never by the viewer's browser.

import { isDiscordGhost } from "./discordSender.ts";
import { MEDIA_PROXY_PREFIX } from "./mediaHeaders.ts";

/** The ONE allowlist of GIF hosts, exact hostnames: Discord's picker (Klipy; Tenor before it) and
 *  Giphy's direct media hosts. No wildcard: a subdomain is another host. */
const GIF_HOSTS = new Set(["static.klipy.com", "media.tenor.com", "c.tenor.com", "media.giphy.com", "i.giphy.com"]);

/** The files a GIF is: a looping video, or an animated picture. */
const GIF_FILE = /\.(mp4|webm|gif)$/i;

const MAX_URL_LENGTH = 2048;

/** The site's GIF route. Under the media proxy's prefix, so proxy.ts gives it the same sandbox CSP.
 *  @test-only exported so bridgedGif.test.ts can hold it under MEDIA_PROXY_PREFIX; this module is its caller. */
export const GIF_PROXY_PATH = `${MEDIA_PROXY_PREFIX}gif`;

/** `raw` as a GIF file the site may fetch: https, a host in GIF_HOSTS exactly, no credentials, no
 *  port, a path ending in a GIF file type. Anything else is null. */
export function gifSourceUrl(raw: string): URL | null {
  if (typeof raw !== "string" || raw.length > MAX_URL_LENGTH) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (!GIF_HOSTS.has(u.hostname)) return null;
  if (!GIF_FILE.test(u.pathname)) return null;
  return u;
}

export type BridgedGif = { src: string; title: string; kind: "video" | "image" };

const BODY = /^\[GIF\] (?:(.*\S) )?(\S+)$/;
// OOYE's escaper (html-es6cape, through its html-template-tag): exactly these six characters.
const ESCAPES: Record<string, string> = { "&": "&amp;", ">": "&gt;", "<": "&lt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };
const escapeHtml = (s: string) => s.replace(/[&><"'`]/g, (c) => ESCAPES[c]!);

/** The GIF a message is, or null. `content` is what the row renders (an edit's m.new_content). */
export function bridgedGif(content: Record<string, unknown>, senderId: string): BridgedGif | null {
  if (!isDiscordGhost(senderId) || content.msgtype !== "m.text") return null;
  const { body, format, formatted_body: html } = content;
  if (typeof body !== "string" || typeof html !== "string" || format !== "org.matrix.custom.html") return null;
  const m = BODY.exec(body);
  if (!m) return null;
  const title = m[1] ?? "";
  const url = gifSourceUrl(m[2]!);
  if (!url) return null;
  // The formatted body must be OOYE's blockquote naming the same file — and nothing else.
  const raw = m[2]!;
  const inner = title ? `<a href="${escapeHtml(raw)}">${escapeHtml(title)}</a>` : escapeHtml(raw);
  if (html !== `<blockquote>➿ ${inner}</blockquote>`) return null;
  return {
    src: `${GIF_PROXY_PATH}?u=${encodeURIComponent(url.href)}`,
    title,
    kind: /\.gif$/i.test(url.pathname) ? "image" : "video",
  };
}
