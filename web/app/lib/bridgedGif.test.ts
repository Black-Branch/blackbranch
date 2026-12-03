// A GIF picked in Discord's GIF picker reaches Matrix through Out Of Your Element as TEXT: body
// `[GIF] <title> <direct media url>`, formatted_body `<blockquote>➿ <a href="<url>"><title></a></blockquote>`
// (OOYE 3.8.3 message-to-event.js, the Klipy branch, as 3.7; no title = the bare url in both). Nothing is
// uploaded to Matrix. bridgedGif() recognises exactly that, from a bridge ghost, on an allowlisted
// host, for a media file — and nothing else — so the row can show the GIF instead of a bare link.
// Run: node --test app/lib/bridgedGif.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { bridgedGif, gifSourceUrl, GIF_PROXY_PATH } from "./bridgedGif.ts";
import { MEDIA_PROXY_PREFIX } from "./mediaHeaders.ts";

// Install values are read on first use, so this lands before any is read. OOYE's own
// ghost template.
process.env.INSTALL_VALUES = JSON.stringify({
  "site.origin": "https://example.tv",
  "discordBridge.usernameTemplate": "_ooye_{{.Username}}",
  "discordBridge.displaynameTemplate": "{{or .Nick .GlobalName .Username}}",
});

const GHOST = "@_ooye_casey:example.tv";
const NATIVE = "@casey:example.tv";
const URL_ = "https://static.klipy.com/ii/00aa/b0/8f/neutralClip.mp4";
const TITLE = "A neutral title";

/** OOYE's own shape, built the way its Klipy branch builds it. */
function ooye(url: string, title?: string): Record<string, unknown> {
  return {
    msgtype: "m.text",
    body: title ? `[GIF] ${title} ${url}` : `[GIF] ${url}`,
    format: "org.matrix.custom.html",
    formatted_body: title ? `<blockquote>➿ <a href="${url}">${title}</a></blockquote>` : `<blockquote>➿ ${url}</blockquote>`,
  };
}

/** `url` with a user and password in it (built, so no fixture reads as an address). */
function withCredentials(url: string): string {
  const u = new URL(url);
  u.username = "user";
  u.password = "pw";
  return u.href;
}

const proxied = (url: string) => `${GIF_PROXY_PATH}?u=${encodeURIComponent(url)}`;

test("the bridge's GIF form from a ghost is a GIF: the proxied file, its title, no raw url", () => {
  assert.deepEqual(bridgedGif(ooye(URL_, TITLE), GHOST), { src: proxied(URL_), title: TITLE, kind: "video" });
});

test("a GIF with no title is still a GIF (OOYE then sends the bare url in both bodies)", () => {
  assert.deepEqual(bridgedGif(ooye(URL_), GHOST), { src: proxied(URL_), title: "", kind: "video" });
});

test("a title with an ampersand is matched against its escaped form in the formatted body", () => {
  const c = ooye(URL_, "Salt & pepper");
  c.formatted_body = `<blockquote>➿ <a href="${URL_}">Salt &amp; pepper</a></blockquote>`;
  assert.equal(bridgedGif(c, GHOST)?.title, "Salt & pepper");
  const q = ooye(URL_, "It's a `tick`");
  q.formatted_body = `<blockquote>➿ <a href="${URL_}">It&#39;s a &#96;tick&#96;</a></blockquote>`;
  assert.equal(bridgedGif(q, GHOST)?.title, "It's a `tick`", "OOYE escapes ' and ` too");
});

test("a .gif file is a picture, an .mp4 or .webm a looping video", () => {
  assert.equal(bridgedGif(ooye("https://media.tenor.com/x/y.gif", TITLE), GHOST)?.kind, "image");
  assert.equal(bridgedGif(ooye("https://media.tenor.com/x/y.webm", TITLE), GHOST)?.kind, "video");
  assert.equal(bridgedGif(ooye("https://i.giphy.com/x.MP4", TITLE), GHOST)?.kind, "video");
});

test("a native user writing the very same markup is NOT a GIF (only the bridge sends this)", () => {
  assert.equal(bridgedGif(ooye(URL_, TITLE), NATIVE), null);
  assert.equal(bridgedGif(ooye(URL_, TITLE), "@ooye_casey:example.tv"), null, "a lookalike localpart is not a ghost");
  assert.equal(bridgedGif(ooye(URL_, TITLE), ""), null, "no sender");
});

test("a ghost linking a host that is not on the list is NOT inlined", () => {
  for (const url of [
    "https://example.test/clip.mp4",
    "https://static.klipy.com.example.test/clip.mp4",
    "https://evilstatic.klipy.com/clip.mp4",
    "https://klipy.com/clip.mp4",
    "https://tenor.com/clip.mp4",
  ]) assert.equal(bridgedGif(ooye(url, TITLE), GHOST), null, url);
});

test("a ghost linking a page (not a media file) on a listed host is NOT inlined", () => {
  for (const url of [
    "https://static.klipy.com/ii/x/page.html",
    "https://static.klipy.com/ii/x/clip",
    "https://media.tenor.com/x/y.svg",
    "https://static.klipy.com/ii/x/clip.mp4/",
  ]) assert.equal(bridgedGif(ooye(url, TITLE), GHOST), null, url);
});

test("the shape must be OOYE's exactly: msgtype, [GIF] body, ➿ blockquote naming the same url", () => {
  const ok = ooye(URL_, TITLE);
  assert.ok(bridgedGif(ok, GHOST), "the unaltered shape passes — every refusal below is the one change");
  assert.equal(bridgedGif({ ...ok, msgtype: "m.notice" }, GHOST), null, "m.notice");
  assert.equal(bridgedGif({ ...ok, body: `${TITLE} ${URL_}` }, GHOST), null, "no [GIF] marker");
  assert.equal(bridgedGif({ ...ok, body: `[GIF] ${TITLE} ${URL_}\nmore` }, GHOST), null, "a second line");
  assert.equal(bridgedGif({ ...ok, formatted_body: undefined, format: undefined }, GHOST), null, "no formatted body");
  assert.equal(bridgedGif({ ...ok, format: "text/plain" }, GHOST), null, "a formatted body in another format");
  assert.equal(bridgedGif({ ...ok, formatted_body: `<a href="${URL_}">${TITLE}</a>` }, GHOST), null, "not the ➿ blockquote");
  assert.equal(bridgedGif({ ...ok, formatted_body: `<blockquote>➿ <a href="https://static.klipy.com/ii/other.mp4">${TITLE}</a></blockquote>` }, GHOST),
    null, "the blockquote names another file");
  assert.equal(bridgedGif({ ...ok, formatted_body: `<blockquote>➿ <a href="${URL_}">${TITLE}</a></blockquote><p>more</p>` }, GHOST),
    null, "anything after the blockquote");
  assert.equal(bridgedGif({ ...ok, body: 42 }, GHOST), null, "a non-string body");
});

test("the edit OOYE sends once Discord's embed arrives (m.new_content) is recognised as the same GIF", () => {
  // The first event is the GIF's page link; Discord adds the embed later and OOYE edits the
  // message into the [GIF] form. The row renders the edit's m.new_content — which has no "* ".
  assert.deepEqual(bridgedGif(ooye(URL_, TITLE), GHOST), { src: proxied(URL_), title: TITLE, kind: "video" });
  const fallback = { ...ooye(URL_, TITLE), body: `* [GIF] ${TITLE} ${URL_}` };
  assert.equal(bridgedGif(fallback, GHOST), null, "the edit's own '* ' fallback body is not the content the row shows");
});

test("gifSourceUrl: exact https hosts, no credentials, no port, a media file", () => {
  for (const host of ["static.klipy.com", "media.tenor.com", "c.tenor.com", "media.giphy.com", "i.giphy.com"]) {
    assert.equal(gifSourceUrl(`https://${host}/a/b.mp4`)?.hostname, host, host);
    assert.equal(gifSourceUrl(`https://${host.toUpperCase()}/a/b.mp4`)?.hostname, host, `${host}, any case`);
  }
  assert.equal(gifSourceUrl("https://i.giphy.com/a.gif?cid=1")?.search, "?cid=1", "a query is kept");
  for (const bad of [
    "http://static.klipy.com/a.mp4",
    withCredentials("https://static.klipy.com/a.mp4"),
    "https://static.klipy.com:8443/a.mp4",
    "https://static.klipy.com./a.mp4",
    "https://media0.giphy.com/a.mp4",
    "//static.klipy.com/a.mp4",
    "static.klipy.com/a.mp4",
    "javascript:alert(1)//static.klipy.com/a.mp4",
    "",
    `https://static.klipy.com/${"a".repeat(2100)}.mp4`,
  ]) assert.equal(gifSourceUrl(bad), null, bad);
});

test("the GIF route lives under the media proxy's prefix, so the proxy's sandbox CSP covers it", () => {
  assert.ok(GIF_PROXY_PATH.startsWith(MEDIA_PROXY_PREFIX), GIF_PROXY_PATH);
  assert.equal(GIF_PROXY_PATH, "/api/matrix/media/gif");
});
