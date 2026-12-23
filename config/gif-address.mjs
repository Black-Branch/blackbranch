// Which GIF addresses a chat line may carry and draw. ONE rule where a GIF enters (stream-ingest's
// Twitch reader, stream-api's /chat and /chat/native) and again where it is drawn (web's chat row), so
// the three cannot drift apart:
//   https only; the host exactly one of GIPHY's or KLIPY's media hosts (both, whichever service the
//   install searches now: a GIF sent before a switch still draws); no user name, password or port;
//   the path ending .gif or .webp; at most 512 characters. The address is returned UNCHANGED (its
//   query string kept), or null.
// A GIF's id is letters and digits (1–64); its placeholder (the text the line keeps, the map's key)
// starts with "[" and ends with "]", at most 200 characters. A line carries at most 5.
//
// Imports nothing and exports one name: tools/gen-instance-schema.mjs copies this file's TEXT into
// stream-api, stream-ingest and web.

export const GIF_ADDRESS = (() => {
  const HOSTS = new Set(['media.giphy.com', 'media0.giphy.com', 'media1.giphy.com', 'media2.giphy.com',
    'media3.giphy.com', 'media4.giphy.com', 'i.giphy.com',
    'static.klipy.com', 'static1.klipy.com', 'static2.klipy.com']);
  const MAX_URL = 512;
  const MAX_PLACEHOLDER = 200;
  const MAX_GIFS = 5;
  const ID_RE = /^[A-Za-z0-9]{1,64}$/;

  /** The address unchanged when GIPHY or KLIPY serves it as a GIF or WebP over https, else null. */
  function gifUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_URL) return null;
    let u;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!HOSTS.has(u.hostname)) return null;
    if (!/\.(gif|webp)$/i.test(u.pathname)) return null;
    return raw;
  }

  function gifId(raw) {
    return typeof raw === 'string' && ID_RE.test(raw) ? raw : null;
  }

  function placeholder(raw) {
    return typeof raw === 'string' && raw.length >= 2 && raw.length <= MAX_PLACEHOLDER
      && raw.startsWith('[') && raw.endsWith(']') ? raw : null;
  }

  function dim(raw) {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 && n <= 10000 ? n : null;
  }

  /**
   * A line's GIF map with every entry checked: { "<placeholder>": { id, url, w?, h? } }, at most 5,
   * or null when none stands. Anything else in an entry is dropped.
   */
  function gifMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    let n = 0;
    for (const [key, v] of Object.entries(raw)) {
      if (n >= MAX_GIFS) break;
      if (!placeholder(key) || !v || typeof v !== 'object') continue;
      const id = gifId(v.id);
      const url = gifUrl(v.url);
      if (!id || !url) continue;
      const w = dim(v.w);
      const h = dim(v.h);
      out[key] = { id, url, ...(w && h ? { w, h } : {}) };
      n++;
    }
    return n ? out : null;
  }

  return Object.freeze({ MAX_GIFS, gifUrl, gifId, placeholder, gifMap });
})();
