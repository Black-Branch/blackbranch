// The forum relay's helpers for files, emoji and reactions (task 78). Pure: no I/O, no Discord, no
// homeserver. forum.js does the calls; this file decides what a file IS (from its bytes), where a
// Discord file may be fetched from, whether the bridge's emoji table has the shape this relay
// knows, and the emoji forms OOYE writes — so a Discord author's message looks the same whether it
// came through the bridge or the mirror.
"use strict"
const crypto = require("node:crypto")

/** A file the mirror carries: at most this big… */
const FILE_MAX = 8 * 1024 * 1024
/** …and at most this many on one message. Discord's webhook limit is 10 MiB a file in an unboosted
 *  server (2024); 8 MiB leaves a margin. Both are stated on the Forum card. */
const FILES_MAX = 4

/** The types carried, and the Matrix kind each becomes (OOYE's msgtypes). Never SVG or HTML. */
const KINDS = {
  "image/png": "m.image", "image/jpeg": "m.image", "image/gif": "m.image", "image/webp": "m.image",
  "video/mp4": "m.video", "video/webm": "m.video",
  "application/pdf": "m.file", "text/plain": "m.file",
}
const kindOf = (type) => KINDS[type] ?? null

/** The MP4 video brands (ISO/IEC 14496-12 major brands for .mp4 video). */
const MP4_BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "M4V "])

/** A file's REAL type from its first bytes — never its name, never what the sender declared.
 *  → one of KINDS' types, or null (refused). Plain text must be UTF-8 without NUL and must not
 *  start with markup (an HTML or SVG file is refused, whatever its name). */
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null
  const at = (i, s) => buf.length >= i + s.length && buf.toString("latin1", i, i + s.length) === s
  if (buf[0] === 0x89 && at(1, "PNG\r\n\x1a\n")) return "image/png"
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg"
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif"
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp"
  // ISO media (`ftyp` at 4) is many things — HEIC/AVIF pictures, QuickTime .mov, .m4a audio —
  // and only the MP4 video brands play as video/mp4: the brand after `ftyp` decides, else refused.
  if (at(4, "ftyp")) return MP4_BRANDS.has(buf.toString("latin1", 8, 12)) ? "video/mp4" : null
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video/webm"
  if (at(0, "%PDF-")) return "application/pdf"
  const head = buf.subarray(0, 4096)
  if (head.includes(0)) return null
  // Read as a stream: a character the 4,096-byte cut splits is not an error (it continues later).
  let text
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: buf.length > head.length }) } catch { return null }
  if (/^\s*</.test(text)) return null
  return "text/plain"
}

/** The ONE address rule for Discord's files: https, exactly Discord's two file hosts, the default
 *  port, no user part — or, in the tests only, the configured loopback stand-in (`cdnBase`). */
function cdnAllowed(url, cdnBase) {
  if (typeof url !== "string" || !url) return false
  if (cdnBase && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(cdnBase) && url.startsWith(`${cdnBase}/`)) return true
  let u
  try { u = new URL(url) } catch { return false }
  return u.protocol === "https:" && (u.hostname === "cdn.discordapp.com" || u.hostname === "media.discordapp.net")
    && u.port === "" && u.username === "" && u.password === ""
}

/** The bridge's (OOYE v3.8.3, as v3.7) emoji table, src/db/orm-defs.d.ts: emoji { emoji_id, name, animated,
 *  mxc_url }. The relay writes there ONLY when the table has exactly these columns (a bridge
 *  upgrade that changes it fails closed: no write, a reason on the card), and only INSERT OR IGNORE. */
const EMOJI_COLUMNS = ["animated", "emoji_id", "mxc_url", "name"]
function emojiTableOk(db) {
  try {
    const cols = db.prepare("PRAGMA table_info(emoji)").all().map((r) => r.name).sort()
    return cols.length === EMOJI_COLUMNS.length && cols.every((c, i) => c === EMOJI_COLUMNS[i])
  } catch { return false }
}

const escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** OOYE's custom-emoji HTML (d2m/converters/message-to-event.js:66-74): each `:name:` of an emoji
 *  in `emoji` (with an mxc picture) becomes its <img data-mx-emoticon>; the rest of the words are
 *  escaped. → { body (unchanged), html } — html null when no emoji was placed (body only, as today). */
function withEmoji(body, emoji) {
  const pics = new Map((Array.isArray(emoji) ? emoji : []).filter((e) => e && /^[A-Za-z0-9_]{1,32}$/.test(e.name ?? "") && /^mxc:\/\/[^/\s]+\/[A-Za-z0-9_-]+$/.test(e.mxc ?? "")).map((e) => [e.name, e.mxc]))
  if (!pics.size) return { body, html: null }
  let placed = false
  const html = String(body).split(/(:[A-Za-z0-9_]{1,32}:)/).map((part) => {
    const name = /^:([A-Za-z0-9_]{1,32}):$/.exec(part)?.[1]
    if (name && pics.has(name)) { placed = true; return `<img data-mx-emoticon height="32" src="${pics.get(name)}" title=":${name}:" alt=":${name}:">` }
    return escapeHtml(part)
  }).join("")
  return { body, html: placed ? html : null }
}

/** A Unicode emoji reaction: emoji characters only (no letters, no markup), short. Free text is
 *  not a reaction (OOYE drops it too, m2d/converters/emoji.js). */
function unicodeReaction(s) {
  if (typeof s !== "string" || !s || [...s].length > 10) return false
  // A keycap (1️⃣ #️⃣) is an emoji; digits alone, letters or markup are not (the site's rule too,
  // web mirrorText.ts isUnicodeEmoji).
  if (/^[0-9#*]\ufe0f?\u20e3$/.test(s)) return true
  if (/[A-Za-z<>&]/.test(s)) return false
  return /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3)+$/u.test(s)
    && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s)
}

/** THE message as Discord stores it (task 78, the reviewer's B1): its words trimmed, and each file
 *  by the name and size it was sent with. The send posts exactly `content`; a lost send's record
 *  keeps `fingerprint()` of this; the search takes `fingerprint()` of what Discord returns — one
 *  function on both sides, so the two can never drift apart (emotes, the reply line, files). */
function storedMessage(content, files = []) {
  return { content: String(content ?? "").trim(), attachments: (Array.isArray(files) ? files : []).map((x) => ({ filename: String(x?.name ?? x?.filename ?? ""), size: Number(x?.size) || 0 })) }
}
/** A stored message's fingerprint: its words and its files (name and size, in any order). A
 *  Discord message (`{content, attachments:[{filename, size}]}`) or a storedMessage() alike. */
function fingerprint(msg) {
  const files = (Array.isArray(msg?.attachments) ? msg.attachments : []).map((a) => `${String(a?.filename ?? "")}\u0000${Number(a?.size) || 0}`).sort()
  return crypto.createHash("sha256").update(JSON.stringify([String(msg?.content ?? "").trim(), files])).digest("hex")
}

/** Synapse's admin media API, as it really answers (asked of a real one: Synapse v1.162 behind MAS
 *  1.26, task 78 round 4; pinned by web/app/lib/forumMirror/mediaJanitor.hs.test.ts): the query
 *  `GET /_synapse/admin/v1/media/<server>/<id>` answers `{ media_info: { …, user_id } }` — the
 *  uploader NESTED; a delete answers `{ deleted_media: [id], total }`; a file not there (either call)
 *  answers 404 `M_NOT_FOUND`; an older Synapse without the query, 404 `M_UNRECOGNIZED`; a token that
 *  is not an admin's, 403; one that is not active, 401. */
function uploaderOf(json) {
  const u = json?.media_info?.user_id
  return typeof u === "string" ? u : null
}
/** → ok · gone · unsupported · notAllowed · unreachable */
function adminVerdict(status, json) {
  if (status === 200 && json && typeof json === "object") return "ok"
  if (status === 404 && json?.errcode === "M_NOT_FOUND") return "gone"
  if (status === 404 && json?.errcode === "M_UNRECOGNIZED") return "unsupported"
  if (status === 401 || status === 403) return "notAllowed"
  return "unreachable"
}

/** A delete is done only when the homeserver says it deleted THIS file (the reviewer's S2: a 200
 *  with `{}` or an empty list — a proxy, a no-op — deletes nothing). → ok · gone · … (adminVerdict). */
function deleteVerdict(status, json, id) {
  const v = adminVerdict(status, json)
  if (v !== "ok") return v
  return Array.isArray(json?.deleted_media) && json.deleted_media.includes(id) ? "ok" : "unreachable"
}

module.exports = { FILE_MAX, FILES_MAX, KINDS, kindOf, sniff, cdnAllowed, EMOJI_COLUMNS, emojiTableOk, withEmoji, unicodeReaction, escapeHtml, storedMessage, fingerprint, MP4_BRANDS, uploaderOf, adminVerdict, deleteVerdict }
