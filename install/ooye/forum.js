// The forum relay: the ONE piece of the forum mirror that talks to Discord, inside the bridge's
// container, where the bot token and the appservice token already are (registration.yaml). The site
// decides everything else (what to send, the word filter, bans, limits, the record of what is
// mirrored); it reaches this through the bridge's door (door.js, /v1/forum/*). Neither token leaves
// the container, and the bridge (OOYE) is never asked to link the forum channel: OOYE ignores an
// unlinked channel, so the relay and the bridge never touch the same thing.
//
// What it does, and nothing more:
//   • listens to Discord (its own gateway session with the bridge's bot: Discord allows several
//     sessions of one bot) for posts, comments, edits and deletes in the ONE forum channel it is set
//     to, and keeps them as numbered events the site reads (`events(after)`);
//   • sends the site's posts and comments to that forum through its own webhook (name + picture per
//     message), and edits or deletes only the messages it sent itself;
//   • writes a Discord post or comment into the ONE forum room it is set to, as that Discord
//     person's bridge account (the account OOYE uses for them everywhere else: an existing one is
//     read from OOYE's database, a new one is claimed there the way OOYE claims it), and edits or
//     removes only the events it wrote itself, and only for messages it saw on Discord.
// Every Discord or homeserver call has a deadline and a size cap. Every answer is one of a few
// fixed outcomes; an error's own text never leaves this file. A repeated request (the same `key`)
// gets the first answer again, so a retry after a lost answer never posts twice.
//
// THE TWO RULES (every decision below is checked against them; systems/forum-discord-mirror.md):
//   OWNERSHIP — a Discord message is the mirror's ONLY when Discord itself says (a) it sits in a
//     post of a forum this relay has been paired with (st.forums), and (b) its webhook is one this
//     relay created for the mirror, or one Discord says THIS bot's user made for THIS bot's
//     application (st.hooks; never adopted before the bot's own id is known). A caller's word (a
//     webhook id the site names) is never proof: it may only narrow. The state file is a claim,
//     not proof: each saved webhook id carries a seal made with the appservice token (nothing
//     without that token can add one), a file without valid seals keeps none, and the cached
//     webhook is checked against Discord's own list (the madeByUs rule) before it is used again. Every edit or removal on
//     Discord goes through oursOnDiscord(), and nothing else ever edits or removes — with ONE
//     exception (task 78): the bot's own reaction (`…/reactions/<emoji>/@me`, standing for the site's
//     reactors), only on a message in a post of a paired forum (reactOnDiscord). Nobody else's
//     reaction is ever touched.
//   ERASE COMPLETION — a removal is reported done ONLY when Discord answered that the copy is
//     gone: a 2xx to the removal, or a 404 for the message or its post. A lookup that did not
//     finish (no answer, a 5xx, a 429, no webhook) is "unreachable" and is tried again; it is never
//     reported as "nothing there". A search for a lost send counts as answered only when it
//     covered every place the copy can be (the forum's open AND archived posts, back to the send
//     time; every page of the post's messages since then), and compared the form Discord stores
//     (storedForm(), the same function the send uses); a search that cannot reach the send time
//     within its bound says so ("unsure", why: tooMany), never "nothing there".
//
// State: <data>/forum-relay.json (0600: it holds the webhook's token). BB_DISCORD_API,
// BB_DISCORD_GATEWAY and BB_DISCORD_CDN move Discord to a loopback stand-in (the tests only).
"use strict"
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const media = require("./forum-media.js")

const SNOW = /^\d{17,20}$/
const ROOM = /^![A-Za-z0-9._~+/=:-]{1,255}$/
const EVENT = /^\$[A-Za-z0-9._~+/=:-]{1,255}$/
const KEY = /^[A-Za-z0-9:._$!@=+/-]{1,300}$/
const loopback = (v, scheme) => (v && new RegExp(`^${scheme}://127\\.0\\.0\\.1:\\d{1,5}(/.*)?$`).test(v) ? v : null)
const API = loopback(process.env.BB_DISCORD_API, "http") || "https://discord.com/api/v10"
const GATEWAY = loopback(process.env.BB_DISCORD_GATEWAY, "ws") || "wss://gateway.discord.gg/?v=10&encoding=json"
const CDN = loopback(process.env.BB_DISCORD_CDN, "http") || "https://cdn.discordapp.com"
/** Every deadline and wait the relay uses, in ms. These are the production values (pinned by
 *  install/ooye-forum-timing.test.mjs). A test run may SHRINK them through BB_FORUM_TIMING (JSON,
 *  read once here), honoured only while Discord itself is a loopback stand-in — so no test sleeps
 *  on a production timeout, and nothing outside a test can change them. */
const TIMING = (() => {
  // uploadBytesPerS: the slowest upload a send with files is given time for (its deadline is
  // restMs + its bytes at this rate). messageKeepMs: how long a Discord post or comment stays in the
  // event list after it was seen — past the longest a write for it can still come (the site holds a
  // job at most 24 h, then retries for under 3 h more). siteWaitMs: how long the site waits for a
  // send's answer (web forumMirror/mirrorDoor.ts SEND_MS): a post or comment not yet handed to
  // Discord by then is never sent (the site has written "unreachable" and tries again), so a copy
  // never lands later than this after the site asked — the bound the site's twin check counts on
  // (mirror.ts LOST_TWIN_S).
  const prod = { restMs: 15_000, matrixMs: 15_000, saveMs: 1000, stableMs: 60_000, readyMs: 30_000, backoffMs: 1000, backoffMaxMs: 60_000, uploadBytesPerS: 262_144, messageKeepMs: 30 * 3_600_000, siteWaitMs: 60_000 }
  if (!loopback(process.env.BB_DISCORD_API, "http")) return prod
  let o = {}
  try { o = JSON.parse(process.env.BB_FORUM_TIMING ?? "{}") ?? {} } catch { o = {} }
  // The one older test knob, kept: the hello → READY deadline.
  if (Number(process.env.BB_FORUM_READY_MS) > 0 && o.readyMs === undefined) o.readyMs = Number(process.env.BB_FORUM_READY_MS)
  const out = { ...prod }
  for (const k of Object.keys(prod)) if (Number.isFinite(o[k]) && o[k] > 0 && o[k] <= prod[k]) out[k] = o[k]
  return out
})()
// GUILDS (thread create/update/delete), GUILD_MESSAGES, MESSAGE_CONTENT (privileged; the bridge needs it already).
// … and GUILD_MESSAGE_REACTIONS (task 78: reactions both ways).
const INTENTS = (1 << 0) | (1 << 9) | (1 << 10) | (1 << 15)
const FATAL_CLOSE = new Set([4004, 4010, 4011, 4012, 4013, 4014])
const REST_MS = TIMING.restMs
const SITE_WAIT_MS = TIMING.siteWaitMs
const MATRIX_MS = TIMING.matrixMs
const AVATAR_MAX = 1_048_576
const ANSWER_MAX = 1_048_576
const CONTENT_MAX = 32_768
/** The event list keeps at least the newest EVENTS_MAX posts and comments (and their edits and
 *  removals); past that an event goes once it is older than TIMING.messageKeepMs, and at the hard
 *  cap MESSAGES_MAX the oldest go at once — each post or comment that goes is remembered as
 *  expired (EXPIRED_MAX ids), so a late write for it says why. Reactions are a list of their own
 *  (REACTIONS_MAX): a flood of them never pushes a post out (the reviewer's B2). */
const EVENTS_MAX = 1000
const MESSAGES_MAX = 5000
const MESSAGE_KEEP_MS = TIMING.messageKeepMs
const EXPIRED_MAX = 20_000
const REACTIONS_MAX = 2000
/** The author of a message Discord deleted, as an older site's door is served it: a well-formed
 *  snowflake that is nobody's (Discord's ids are never this low). */
const FORGOTTEN_AUTHOR = "10000000000000000"
/** A Matrix write of a message with several files, half done (S3): kept until it finishes. */
const PARTIAL_MAX = 500
/** Uploads made for a Discord file (M1): kept so a retry or a restart reuses one, and listed in the
 *  status so the site can remove any that no message holds (the orphan sweep). */
const UPLOADS_MAX = 1000
const UPLOAD_KEEP_MS = 8 * 86_400_000
/** EVERY list of records the state file keeps, and what forgetting one of its entries means — the
 *  ONE registry forget(), the prune and the state file's own test read (the commit review: a list
 *  added later cannot be missed). `scrub`: the entry stays (its seq and ids), its words and its
 *  author go; `drop`: the entry goes; `files`: an upload's name and alt text go (its address stays,
 *  for its removal). */
const RECORD_LISTS = Object.freeze([
  Object.freeze({ name: "events", onForget: "scrub", max: MESSAGES_MAX, kinds: null }),
  Object.freeze({ name: "reactions", onForget: "drop", max: REACTIONS_MAX, kinds: Object.freeze(["react", "unreact", "unreact-all"]) }),
  Object.freeze({ name: "uploads", onForget: "files", max: UPLOADS_MAX, kinds: Object.freeze([]) }),
])
/** EVERY key the state file may hold, and why it holds no one's words (the reviewer's S3): the
 *  writer writes these and only these (a key not declared here is refused, logged once), so no list
 *  can exist outside RECORD_LISTS and forget(). */
const STATE_KEYS = Object.freeze({
  v: "the file's version", config: "the pairing (ids)", webhook: "the mirror's webhook (id, token)", seq: "the event counter",
  events: "RECORD_LISTS", reactions: "RECORD_LISTS", uploads: "RECORD_LISTS",
  done: "a Discord post's or comment's answer per request key (ids and outcomes; a lost send's fingerprint, never its words) — its own list (CREATES_MAX), never pushed out by reactions or file removals",
  doneOther: "every other answer per request key (edits, removals, reactions, the site's writes, file removals: ids and outcomes)",
  sent: "Discord message id → event id and bridge account",
  threads: "Discord post → its forum, title and tags (the post's own, kept while it lives)", lastSeen: "post → last message id seen", avatars: "a bridge account's picture by Discord id and avatar hash",
  joined: "bridge accounts seated in the forum", identifies: "sign-on times", hooks: "sealed webhook ids", forums: "forum ids paired before",
  expired: "ids of messages that left the list", partial: "a write's progress: event ids only", servedTo: "the last event handed to the site",
})
/** The list an event of this kind is kept in (`kinds: null` = every other kind). */
const listFor = (kind) => (RECORD_LISTS.find((l) => l.kinds?.includes(kind)) ?? RECORD_LISTS.find((l) => l.kinds === null)).name
/** Every other answer (edits, removals, reactions, writes to the site, file removals): a repeat of
 *  one is harmless (the same transaction id, the same removal), so the newest 3,000 are kept. */
const DONE_MAX = 3000
/** A post's or comment's answer to Discord, kept apart from DONE_MAX's list (the reviewer, round 5):
 *  a retry of a create within the site's hold must never be a second post, and a lost send's
 *  fingerprint (or a failed send's answer) must stay as long as the site may still ask for it (its
 *  SEARCH_KEPT rule, web forumMirror/mirror.ts: while its author has an account, or while that
 *  account's search waits). Reactions and file removals never push one out; past this bound the
 *  oldest ANSWERED create goes first, and a lost send only when nothing else is left (logged). */
const CREATES_MAX = 20_000
const SENT_MAX = 5000
const THREADS_MAX = 2000
const PAGE = 200
const WEBHOOK_NAME = "Black Branch forum"
const ACTIVE_MAX = 4
const WAITING_MAX = 16
const SAVE_MS = TIMING.saveMs
/** A session must stay up this long before the reconnect wait starts again from 1 s. */
const STABLE_MS = TIMING.stableMs
/** Fresh sign-ons (IDENTIFY) a day at most: Discord allows 1000 a day, SHARED with the bridge's own
 *  session, and resets the bot's token past it — which would stop the whole bridge. */
const IDENTIFY_MAX = Number.isInteger(Number(process.env.BB_FORUM_IDENTIFY_MAX)) && Number(process.env.BB_FORUM_IDENTIFY_MAX) > 0 ? Number(process.env.BB_FORUM_IDENTIFY_MAX) : 100
const DAY_MS = 86_400_000
/** From Discord's hello to its READY (or RESUMED): past it the connection is dropped and tried again. */
const READY_MS = TIMING.readyMs
const FALLBACK_NAME = "Discord member"
const DISCORD_EPOCH = 1420070400000n
/** The form Discord stores a post's title and a message's words in (it trims both): what is sent
 *  is this form, and a lost send's hash is made of it — so a later search compares like with like. */
const storedForm = (s) => String(s ?? "").trim()
const sentHash = (title, content) => crypto.createHash("sha256").update(`${storedForm(title)}\n${storedForm(content)}`).digest("hex")
/** A lost send's search reads at most this many pages of the forum's archived posts (100 each). */
const ARCHIVE_PAGES = 20
/** A lost send's copy is made by Discord while its webhook call is out. The window is measured from
 *  the moment the webhook call is MADE (the lookups before it — the post check, the bot's ids, the
 *  webhook list — can take a minute on a cold relay): from 30 s before it (the relay's clock against
 *  Discord's, whose time is in the message's own id: a clock a badly synced machine cannot beat) to
 *  2 × REST_MS + 30 s = 60 s after it (two attempts of a 15 s REST call, plus a margin). A message
 *  made outside this window is never taken for it. Inside it the FULL rule decides, in two places:
 *  here, exactly one message must fit ALL of the send (own webhook, recorded forum, name, words),
 *  else "cannot be checked"; and on the site (mirror.ts outDelete), before anything is removed,
 *  no OTHER author's send to the same post or forum, alive within 600 s of this one's life, may be one the
 *  site cannot PROVE did not land (mirror.ts couldHaveLanded: every state but a refusal or a
 *  recorded copy), and the fit must not already be another author's recorded copy (W1); an erase
 *  that lacks the facts to check this fails closed. Any of these makes it "cannot be checked", the by-hand list, never
 *  a delete. The window alone keeps nothing safe. */
const LOST_BEFORE_MS = 30_000
/** After the call: twice its deadline (two tries), and a margin. */
const LOST_AFTER_MARGIN_MS = 30_000
const lostAfterMs = (deadlineMs) => 2 * deadlineMs + LOST_AFTER_MARGIN_MS
const LOST_AFTER_MS = lostAfterMs(REST_MS)
/** One Discord call: at most this many tries, with a wait between of at most this long (a 429). */
const CALL_TRIES = 2
const RETRY_WAIT_MAX_MS = 5000
/** Added to each such wait (Discord's own figure is the least it asks for). */
const RETRY_WAIT_PAD_MS = 50
/** A send's call deadline: the REST deadline plus its files' bytes at the slowest upload allowed. */
const callDeadlineMs = (bytes) => REST_MS + Math.ceil((bytes * 1000) / TIMING.uploadBytesPerS)
/** …and at most this many pages of a post's messages since the send (100 each). */
const MESSAGE_PAGES = 20
const UA = "DiscordBot (https://blackbranch.app, 1)"

/** When a snowflake was made (ms). */
const snowTime = (id) => Number((BigInt(id) >> 22n) + DISCORD_EPOCH)
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "")

/** OOYE 3.8.3's localpart from a Discord username (src/d2m/converters/user-to-mxid.js downcaseUsername):
 *  the same rule, so a person claimed here gets the account OOYE itself would give them. */
function downcaseUsername(user, includeId) {
  let d = String(user.username || "").toLowerCase().replace(/[ /]/g, "_").replace(/[^a-z0-9._=-]*/g, "").replace(/(?:^[_-]*|[_-]*$)/g, "")
  if (includeId) d = `${user.id}_${d}`
  if (d.length < 2) d = user.id
  return d
}

/** OOYE 3.8.3's sim name choice (userToSimName, unchanged since 3.7): the downcased name, else the old 4-digit tag, else
 *  the name with 2, 3, … — never one already in OOYE's `sim` table. */
function simNameFor(user, taken, includeId) {
  const best = downcaseUsername(user, includeId)
  const prefs = [best]
  if (typeof user.discriminator === "string" && user.discriminator.length === 4 && user.discriminator !== "0000") prefs.push(best + user.discriminator)
  for (const p of prefs) if (!taken.has(p)) return p
  for (let i = 2; ; i++) if (!taken.has(best + i)) return best + i
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) } catch { return null }
}

/** A capped read of a response body; null when it is over the cap. */
async function capped(res, max) {
  const reader = res.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) { await reader.cancel().catch(() => {}); return null }
    parts.push(value)
  }
  return Buffer.concat(parts)
}

/**
 * @param {{ config: string, data: string, log?: (m: string) => void, fetch?: typeof fetch, WebSocket?: any,
 *           now?: () => number, timers?: { set: typeof setTimeout, clear: typeof clearTimeout } }} o
 */
function createForumRelay(o) {
  const log = o.log ?? ((m) => console.log(`[forum] ${m}`))
  const f = o.fetch ?? fetch
  const WS = o.WebSocket ?? globalThis.WebSocket
  const now = o.now ?? Date.now
  const timers = o.timers ?? { set: setTimeout, clear: clearTimeout }
  const file = path.join(o.data, "forum-relay.json")
  const reg = readJson(path.join(o.config, "registration.yaml"))
  const token = reg?.ooye?.discord_token
  const asToken = reg?.as_token
  const server = reg?.ooye?.server_name
  const origin = typeof reg?.ooye?.server_origin === "string" && /^https?:\/\/[^/]+$/.test(reg.ooye.server_origin) ? reg.ooye.server_origin : null
  const prefix = typeof reg?.ooye?.namespace_prefix === "string" ? reg.ooye.namespace_prefix : null
  const botMxid = typeof reg?.sender_localpart === "string" && server ? `@${reg.sender_localpart}:${server}` : null
  const includeId = reg?.ooye?.include_user_id_in_mxid === true

  const fresh = () => ({ v: 2, config: null, webhook: null, seq: 0, events: [], done: [], doneOther: [], sent: [], threads: {}, lastSeen: {}, avatars: {}, joined: {}, identifies: [], hooks: [], forums: [],
    reactions: [], expired: [], partial: {}, uploads: [], servedTo: 0 })
  const loaded = readJson(file)
  /** @type {ReturnType<typeof fresh>} */
  // Version 1 (before the seals) never ran on a real machine: its webhooks are not carried over.
  const st = loaded && loaded.v === 2 ? { ...fresh(), ...loaded } : loaded && loaded.v === 1 ? { ...fresh(), ...loaded, v: 2, hooks: [], webhook: null } : fresh()
  // OWNERSHIP: a saved webhook id counts only with a seal this relay made (key: the appservice token).
  const hookKey = crypto.createHash("sha256").update(`blackbranch-forum-hooks:${asToken ?? ""}`).digest()
  const sealOf = (id) => crypto.createHmac("sha256", hookKey).update(String(id)).digest("hex")
  const sealed = (h) => !!h && SNOW.test(h.id ?? "") && typeof h.seal === "string" && h.seal.length === 64
    && crypto.timingSafeEqual(Buffer.from(h.seal, "hex"), Buffer.from(sealOf(h.id), "hex"))
  st.hooks = (Array.isArray(st.hooks) ? st.hooks : []).filter(sealed)
  // Task 78's lists: only their own shapes are kept from the file.
  for (const k of ["reactions", "expired", "uploads"]) if (!Array.isArray(st[k])) st[k] = []
  if (!st.partial || typeof st.partial !== "object" || Array.isArray(st.partial)) st.partial = {}
  st.uploads = st.uploads.filter((u) => u && typeof u.k === "string" && typeof u.key === "string" && /^mxc:\/\/[^/\s]+\/[A-Za-z0-9_-]+$/.test(u.mxc ?? ""))
  if (!Number.isInteger(st.servedTo)) st.servedTo = 0
  /** The webhook ids this relay may call its own (sealed). */
  const hookIds = () => st.hooks.map((h) => h.id)
  /** The cached webhook is used again only after Discord's list confirmed it in this process. */
  let webhookChecked = false
  let saveTimer = null
  /** Written at once: what a retry depends on (answers, the webhook, the pairing, the sign-on count). */
  const refusedKeys = new Set()
  /** The state as written: the declared keys only (STATE_KEYS). */
  const declared = () => {
    const out = {}
    for (const k of Object.keys(st)) {
      if (Object.hasOwn(STATE_KEYS, k)) out[k] = st[k]
      else if (!refusedKeys.has(k)) { refusedKeys.add(k); log(`refused to keep an undeclared part of its state: ${k}`) }
    }
    return out
  }
  const save = () => {
    if (saveTimer) { timers.clear(saveTimer); saveTimer = null }
    try {
      fs.writeFileSync(`${file}.new`, JSON.stringify(declared()), { mode: 0o600 })
      fs.renameSync(`${file}.new`, file)
    } catch (e) { log(`could not keep its state: ${e && e.code ? e.code : "write failed"}`) }
  }
  /** Written within a second, once for a burst: the event list and what was last seen. */
  const saveSoon = () => { if (!saveTimer) saveTimer = timers.set(() => { saveTimer = null; save() }, SAVE_MS) }
  // The creates' list; an older file kept every answer in `done`: those of other kinds move to their own.
  const doneMap = new Map((Array.isArray(st.done) ? st.done : []).filter(([k]) => typeof k === "string" && k.startsWith("d:")))
  const otherMap = new Map([...(Array.isArray(st.doneOther) ? st.doneOther : []), ...(Array.isArray(st.done) ? st.done : []).filter(([k]) => typeof k === "string" && !k.startsWith("d:"))])
  st.done = [...doneMap]
  st.doneOther = [...otherMap]
  /** A request key's answer, from whichever list holds it. */
  const doneGet = (k) => doneMap.get(k) ?? otherMap.get(k)
  /** A create's answer: answered ones leave first, a lost send's fingerprint last. */
  const rememberCreate = (k, v) => {
    doneMap.delete(k)
    doneMap.set(k, v)
    while (doneMap.size > CREATES_MAX) {
      const answered = [...doneMap].find(([, x]) => !x?.sent)
      if (answered) { doneMap.delete(answered[0]); continue }
      doneMap.delete(doneMap.keys().next().value)
      log("a lost send's record left the relay's list (more than 20,000 kept): an erase of it will be listed for an admin")
    }
    st.done = [...doneMap]
  }
  const sentMap = new Map(st.sent) // discord message id → { eventId, mxid, kind } (written here) | { ours: true } (sent to Discord here)
  const remember = (map, arr, max, k, v) => {
    map.set(k, v)
    while (map.size > max) map.delete(map.keys().next().value)
    st[arr] = [...map]
  }

  let botId = null
  let gw = { state: "off", words: "off", since: null }
  let socket = null
  let beat = null
  let reconnectTimer = null
  let backoff = TIMING.backoffMs
  /** A session to RESUME after a drop (Discord replays what was missed): no new sign-on is spent. */
  let session = null
  let upSince = null
  let readyTimer = null
  let stopping = false
  let lastEventAt = null

  // ── Discord REST ───────────────────────────────────────────────────────────────────────────────
  /** → { status, json } | { status: null } (no answer in time / too big). One wait on a short 429. */
  async function discord(method, p, body, { auth = true, retry = true, files = null, deadlineMs = REST_MS } = {}) {
    for (let i = 0; i < CALL_TRIES; i++) {
      let res
      // Files go as multipart: payload_json + files[n] (Discord's "Uploading Files"); a fresh form
      // each try (a sent body cannot be read twice).
      let form = null
      if (files && files.length) {
        form = new FormData()
        form.append("payload_json", JSON.stringify(body ?? {}))
        files.forEach((x, n) => form.append(`files[${n}]`, new Blob([x.buf], { type: x.type }), x.name))
      }
      try {
        res = await f(API + p, {
          method, redirect: "error", signal: AbortSignal.timeout(deadlineMs),
          headers: { "User-Agent": UA, ...(auth ? { Authorization: `Bot ${token}` } : {}), ...(form || body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(form ? { body: form } : body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      } catch { return { status: null } }
      const raw = await capped(res, ANSWER_MAX).catch(() => null)
      if (raw === null) return { status: null }
      let json = null
      try { json = raw.length ? JSON.parse(raw.toString("utf8")) : null } catch { /* a non-JSON answer: status only */ }
      if (res.status === 429 && retry && i === 0) {
        const wait = Math.ceil((Number(json?.retry_after) || 1) * 1000)
        if (wait <= RETRY_WAIT_MAX_MS) { await new Promise((r) => timers.set(r, wait + RETRY_WAIT_PAD_MS)); continue }
      }
      return { status: res.status, json }
    }
    return { status: 429, json: null }
  }

  const WORDS = {
    refused: "Discord refused it.",
    limited: "Discord asked the mirror to slow down.",
    unsure: "The bridge lost touch with Discord while sending it: it may or may not be on Discord.",
    unreachable: "The bridge could not reach Discord.",
    notOurs: "That message was not sent by the mirror.",
    unknownThread: "That post is not in the mirrored forum.",
    off: "The mirror is off on the bridge.",
    shape: "The request is not one the mirror makes.",
    hsRefused: "The site's server refused it.",
    hsUnreachable: "The bridge could not reach the site's server.",
    unknownMessage: "The bridge did not see that Discord message (or it is too old).",
    noAccount: "The bridge could not make that Discord person's account on the site's server.",
    busy: "The bridge is busy; it is tried again.",
    noRecord: "The bridge has no record of that send (its state was lost): whether it reached Discord cannot be checked.",
    tooMany: "Too many posts went quiet on Discord since that send for the bridge to search them all: whether it is there cannot be checked.",
    ambiguous: "More than one message with those words was found since that send, and the bridge cannot tell which is the copy: it cannot be checked.",
    notForum: "That channel is not a forum channel of the Discord server the bridge is linked to.",
    noEmoji: "Discord has no such emoji for a reaction.",
    expired: "The bridge no longer has that Discord message: it was held longer than a write for it can come.",
    notLinked: "That Discord server is not the one the bridge is linked to.",
  }
  const outcome = (r, create) => {
    if (r.status === null) return { ok: false, outcome: create ? "unsure" : "unreachable", status: null, words: create ? WORDS.unsure : WORDS.unreachable }
    if (r.status === 429) return { ok: false, outcome: "limited", status: 429, words: WORDS.limited }
    if (r.status >= 500) return { ok: false, outcome: "unreachable", status: r.status, words: WORDS.unreachable }
    return { ok: false, outcome: "refused", status: r.status, words: WORDS.refused }
  }

  /** A webhook this relay itself made (or found it had made) for the mirror: kept for good, so a copy
   *  an earlier one wrote is still known as the mirror's. Never an id a caller names. */
  const ownHook = (id) => { if (SNOW.test(id ?? "") && !hookIds().includes(id)) { st.hooks = [...st.hooks, { id, seal: sealOf(id) }].slice(-50); save() } }
  /** The bot's own user id and application id, asked of Discord when READY has not said them yet. */
  let appId = null
  async function whoAmI() {
    if (!botId) {
      const me = await discord("GET", "/users/@me")
      if (me.status === 200 && SNOW.test(me.json?.id ?? "")) botId = me.json.id
    }
    if (!appId) {
      const app = await discord("GET", "/applications/@me")
      if (app.status === 200 && SNOW.test(app.json?.id ?? "")) appId = app.json.id
    }
    return !!botId && !!appId
  }
  /** OWNERSHIP (b): a webhook Discord says this bot's own user made, for this bot's application. */
  const madeByUs = (w) => !!w && w.type === 1 && SNOW.test(w.id ?? "") && !!botId && !!appId && w.user?.id === botId && w.application_id === appId

  async function ensureWebhook(force = false) {
    const ch = st.config?.channelId
    if (!ch) return null
    // Never adopt a webhook before the bot knows who it is: a same-named one by anyone else is not ours.
    if (!(await whoAmI())) return { error: { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable } }
    // The cached one, once Discord's list has confirmed it in this process (the file is a claim).
    if (!force && webhookChecked && st.webhook && st.webhook.channelId === ch) return st.webhook
    const list = await discord("GET", `/channels/${ch}/webhooks`)
    if (list.status === 200 && Array.isArray(list.json)) {
      // The cached webhook first, if Discord says it is still this bot's; else another of ours.
      const cached = st.webhook && list.json.find((w) => w && w.id === st.webhook.id && madeByUs(w) && typeof w.token === "string")
      const mine = cached || list.json.find((w) => w && w.name === WEBHOOK_NAME && madeByUs(w) && typeof w.token === "string")
      webhookChecked = true
      // After a lost state file: the mirror's webhooks Discord says this bot made here are its own again.
      for (const w of list.json) if (w && w.name === WEBHOOK_NAME && madeByUs(w)) ownHook(w.id)
      if (mine && SNOW.test(mine.id)) { st.webhook = { id: mine.id, token: mine.token, channelId: ch }; ownHook(mine.id); save(); return st.webhook }
    } else if (list.status !== 200) return { error: outcome(list, false) }
    const made = await discord("POST", `/channels/${ch}/webhooks`, { name: WEBHOOK_NAME })
    // One the relay itself just created: recorded (sealed) at creation.
    if (made.status === 200 && made.json && SNOW.test(made.json.id) && typeof made.json.token === "string") {
      webhookChecked = true
      st.webhook = { id: made.json.id, token: made.json.token, channelId: ch }
      ownHook(made.json.id)
      save()
      return st.webhook
    }
    return { error: outcome(made, false) }
  }

  /** Is `threadId` a post of a forum this relay has been paired with (now or before)? Asked of Discord. */
  async function inMirroredForum(threadId) {
    if (!SNOW.test(threadId ?? "")) return false
    const r = await discord("GET", `/channels/${threadId}`)
    if (r.status === 404) return "gone"
    if (r.status !== 200 || !r.json) return null
    noteThread(r.json)
    const forums = new Set([...(st.forums ?? []), st.config?.channelId].filter(Boolean))
    return forums.has(r.json.parent_id)
  }

  /** Is `threadId` a post of the forum this relay is set to? Known, or asked of Discord once. */
  async function isForumThread(threadId) {
    if (!SNOW.test(threadId ?? "")) return false
    const known = st.threads[threadId]
    if (known) return known.parent === st.config?.channelId
    const r = await discord("GET", `/channels/${threadId}`)
    if (r.status !== 200 || !r.json) return false
    noteThread(r.json)
    return r.json.parent_id === st.config?.channelId
  }

  function noteThread(t) {
    if (!t || !SNOW.test(t.id ?? "") || !SNOW.test(t.parent_id ?? "")) return null
    const ours = st.threads[t.id]?.ours === true
    st.threads[t.id] = { parent: t.parent_id, name: str(t.name, 100), tags: Array.isArray(t.applied_tags) ? t.applied_tags.filter((x) => SNOW.test(x)).slice(0, 5) : [], ...(ours ? { ours } : {}) }
    const ids = Object.keys(st.threads)
    if (ids.length > THREADS_MAX) for (const id of ids.slice(0, ids.length - THREADS_MAX)) delete st.threads[id]
    return st.threads[t.id]
  }

  const validName = (v) => typeof v === "string" && v.trim().length >= 1 && v.length <= 80 && !/discord|clyde/i.test(v) && !/^(everyone|here)$/i.test(v.trim())
  const validAvatar = (v) => v === null || v === undefined || (typeof v === "string" && v.length <= 512 && /^https:\/\/[^\s/]+\/\S*$/.test(v))
  const tagsOf = (v) => (Array.isArray(v) && v.length <= 5 && v.every((x) => typeof x === "string" && SNOW.test(x)) ? v : null)

  /** The site's Discord-side request → an answer. Validated whole before anything is sent. */
  // At most ACTIVE_MAX calls at once and WAITING_MAX waiting (then "busy", tried again by the site);
  // a second request with the same key while the first is still running gets the first's answer.
  let active = 0
  const waiting = []
  const inflight = new Map()
  async function slot(fn) {
    if (active >= ACTIVE_MAX) {
      if (waiting.length >= WAITING_MAX) return { ok: false, outcome: "unreachable", status: null, words: WORDS.busy }
      await new Promise((r) => waiting.push(r))
    }
    active++
    try { return await fn() } finally { active--; const next = waiting.shift(); if (next) next() }
  }
  function held(key, fn) {
    const k = String(key)
    if (inflight.has(k)) return inflight.get(k)
    const p = slot(fn).finally(() => inflight.delete(k))
    inflight.set(k, p)
    return p
  }

  async function discordOp(op) {
    const askedAt = now()
    if (!op || typeof op !== "object" || !KEY.test(op.key ?? "")) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
    const prior = doneGet(`d:${op.key}`)
    // "answered": what was sent for this key, if anything — a read, it never sends.
    // ERASE COMPLETION: "nothing was sent" only when the relay knows it (a refusal, a finished
    // search); with no record at all (its file was lost) it cannot tell, and says so ("unsure").
    if (op.op === "answered") {
      if (prior?.ok) return prior
      if (prior?.outcome === "unsure" && prior.sent) return slot(() => findLost(op.key, prior))
      // Forgotten (its hash dropped): it can no longer be looked for — never "nothing there".
      if (prior?.forgotten) return { ok: false, outcome: "unsure", status: null, words: WORDS.noRecord, why: "noRecord" }
      if (prior) return { ok: true }
      return { ok: false, outcome: "unsure", status: null, words: WORDS.noRecord, why: "noRecord" }
    }
    // "forget": an account deletion drops what the relay keeps for that person's lost send (its
    // hash). The key's answer itself stays (without the hash): a repeat of the key is never a second
    // post — so the door key cannot use forget to reopen a send. Anything else is left as it is.
    if (op.op === "forget") {
      if (prior?.sent) { const { sent: _sent, ...rest } = prior; doneMap.set(`d:${op.key}`, { ...rest, forgotten: true }); st.done = [...doneMap]; save() }
      return { ok: true }
    }
    if (prior) return prior
    if (op.op === "gone" || op.op === "reacted") return slot(() => discordOpChecked(op, askedAt))
    return held(`d:${op.key}`, () => discordOpChecked(op, askedAt))
  }

  async function discordOpChecked(op, askedAt = now()) {
    const prior = doneGet(`d:${op.key}`)
    if (prior) return prior
    if (!st.config?.on || !st.config.channelId) return { ok: false, outcome: "unreachable", status: null, words: WORDS.off }
    const startedAt = now()
    // The moment the webhook call itself is made (set by discordOpOnce; the window starts there), and
    // when the site asked (a create not handed to Discord within SITE_WAIT_MS of it is never sent).
    const ctx = { sentAt: null, askedAt }
    const answer = await discordOpOnce(op, ctx)
    // A create's definite answer is kept (a refusal too, so a retry is never a second post; a lost
    // one with what was sent, so it can be looked for). An edit's or removal's only when it worked:
    // a refusal (a permission fixed later, a new webhook) is tried again for real next time.
    const create = op.op === "post" || op.op === "comment"
    const keep = create ? answer.ok || answer.outcome === "refused" || answer.outcome === "unsure" : op.op !== "gone" && op.op !== "reacted" && answer.ok
    if (keep) {
      // A lost send keeps a hash of what was sent (never the words) to look for it later.
      const kept = create && answer.outcome === "unsure"
        ? { ...answer, sent: { op: op.op, forum: st.config.channelId, guild: st.config.guildId, threadId: op.threadId ?? null,
            // The fingerprint of EXACTLY what Discord was given (forum-media.js storedMessage), and how
            // long the call was given: the search's window grows with it.
            fp: ctx.fp ?? null, nameHash: sentHash(op.username ?? "", ""), deadline: ctx.deadlineMs ?? REST_MS,
            titleHash: op.op === "post" ? sentHash(op.title ?? "", "") : null, at: ctx.sentAt ?? startedAt } } : answer
      if (create) rememberCreate(`d:${op.key}`, kept)
      else remember(otherMap, "doneOther", DONE_MAX, `d:${op.key}`, kept)
      save()
    }
    return answer
  }

  async function discordOpOnce(op, ctx = {}) {
    const content = op.content
    const contentOk = typeof content === "string" && content.trim().length >= 1 && content.length <= 2000
    const allowed_mentions = { parse: [] }
    if (op.op === "react" || op.op === "unreact") return reactOnDiscord(op)
    if (op.op === "reacted") return reactedOnDiscord(op)
    if (op.op === "post" || op.op === "comment") {
      // A message's files (task 78): read from the site's own homeserver by the bridge, each checked
      // by its bytes and size; a picture-only message has no words.
      const files = await gatherFiles(op.files)
      if (files.error) return files.error
      const wordsOk = typeof content === "string" && content.length <= 2000 && (content.trim().length >= 1 || files.list.length > 0)
      if (!wordsOk || !validName(op.username) || !validAvatar(op.avatarUrl)) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      if (op.op === "post" && (typeof op.title !== "string" || !op.title.trim() || op.title.length > 100 || !tagsOf(op.tags ?? []))) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      if (op.op === "comment" && !(await isForumThread(op.threadId))) return { ok: false, outcome: "refused", status: null, words: WORDS.unknownThread }
      // The message as Discord will store it: what is sent, and what a lost send's fingerprint is of.
      const stored = media.storedMessage(await emotesOut(storedForm(content), op.emotes), files.list.map((x) => ({ name: x.name, size: x.buf.length })))
      if (stored.content.length > 2000) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      const bytes = files.list.reduce((n, x) => n + x.buf.length, 0)
      const deadlineMs = callDeadlineMs(bytes)
      for (let attempt = 0; attempt < 2; attempt++) {
        const hook = await ensureWebhook(attempt > 0)
        if (!hook) return { ok: false, outcome: "unreachable", status: null, words: WORDS.off }
        if (hook.error) return hook.error
        const q = op.op === "comment" ? `?wait=true&thread_id=${op.threadId}` : "?wait=true"
        // The site no longer waits for this answer (its call has ended): never sent now, so nothing
        // lands that the site cannot place in time (kept as nothing: its next try really sends).
        if (now() - (ctx.askedAt ?? now()) > SITE_WAIT_MS) return { ok: false, outcome: "unreachable", status: null, words: WORDS.busy }
        const body = { content: stored.content, username: op.username.trim(), allowed_mentions, ...(op.avatarUrl ? { avatar_url: op.avatarUrl } : {}),
          ...(op.op === "post" ? { thread_name: storedForm(op.title), applied_tags: op.tags ?? [] } : {}),
          ...(files.list.length ? { attachments: files.list.map((x, n) => ({ id: n, filename: x.name })) } : {}) }
        ctx.sentAt = now()
        ctx.fp = media.fingerprint(stored)
        ctx.deadlineMs = deadlineMs
        const r = await discord("POST", `/webhooks/${hook.id}/${hook.token}${q}`, body, { auth: false, files: files.list, deadlineMs })
        // 10015 Unknown Webhook: someone deleted it on Discord; make a new one, once.
        if (r.status === 404 && r.json?.code === 10015 && attempt === 0) { st.webhook = null; continue }
        if (r.status === 200 && r.json && SNOW.test(r.json.id) && SNOW.test(r.json.channel_id)) {
          const threadId = op.op === "post" ? r.json.channel_id : op.threadId
          if (op.op === "post") { st.threads[threadId] = { parent: st.config.channelId, name: op.title.trim().slice(0, 100), tags: op.tags ?? [], ours: true } }
          remember(sentMap, "sent", SENT_MAX, r.json.id, { ours: true, threadId })
          return { ok: true, threadId, messageId: r.json.id, webhookId: hook.id, ...(op.files !== undefined ? { files: files.list.length, skipped: files.skipped } : {}) }
        }
        return outcome(r, true)
      }
      return { ok: false, outcome: "refused", status: null, words: WORDS.refused }
    }
    if (op.op === "edit" || op.op === "delete") {
      if (op.op === "edit" && !contentOk) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      // Discord's word, not this relay's memory (which forgets): the message is the mirror's webhook's
      // — the one the site recorded as having written it, or (no record) the current one.
      const mine = await oursOnDiscord(op.threadId, op.messageId, op.webhookId)
      if (mine === null) return { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable }
      if (mine === "gone") return op.op === "delete" ? { ok: true, threadId: op.threadId, messageId: op.messageId } : { ok: false, outcome: "refused", status: 404, words: WORDS.refused }
      if (!mine) return { ok: false, outcome: "refused", status: null, words: WORDS.notOurs, why: "notOurs" }
      const hook = await ensureWebhook()
      if (!hook || hook.error) return hook?.error ?? { ok: false, outcome: "unreachable", status: null, words: WORDS.off }
      // A post the mirror made (its first message is the mirror's own, checked above): remove the
      // whole post when the bot may (Manage Threads), else its first message.
      if (op.op === "delete" && op.messageId === op.threadId) {
        const t = await discord("DELETE", `/channels/${op.threadId}`)
        if (t.status === 200 || t.status === 404) return { ok: true, threadId: op.threadId, messageId: op.messageId, whole: true }
      }
      // Written by an earlier webhook of the mirror's own (it was deleted on Discord, or the forum
      // paired again): the bot removes it by its own right (Manage Messages); an edit cannot be made.
      if (mine.webhookId !== hook.id) {
        if (op.op === "edit") return { ok: false, outcome: "refused", status: null, words: WORDS.notOurs, why: "notOurs" }
        const b = await discord("DELETE", `/channels/${op.threadId}/messages/${op.messageId}`)
        if (b.status === 204 || b.status === 200 || b.status === 404) return { ok: true, threadId: op.threadId, messageId: op.messageId }
        return outcome(b, false)
      }
      const p = `/webhooks/${hook.id}/${hook.token}/messages/${op.messageId}?thread_id=${op.threadId}`
      const r = op.op === "edit" ? await discord("PATCH", p, { content: await emotesOut(content, op.emotes), allowed_mentions }, { auth: false }) : await discord("DELETE", p, undefined, { auth: false })
      if (r.status === 200 || r.status === 204 || (op.op === "delete" && r.status === 404)) return { ok: true, threadId: op.threadId, messageId: op.messageId }
      return outcome(r, false)
    }
    if (op.op === "gone") {
      // Discord's own word on whether a message of the forum is still there (a removal on Discord
      // is mirrored only on this, never on an event alone).
      // The ids are the site's own record of a mirrored message: no memory of the thread is needed.
      if (!SNOW.test(op.messageId ?? "") || !SNOW.test(op.threadId ?? "")) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      // Only about posts of the paired forum: the thread is asked first (a removed post is gone).
      const t = await discord("GET", `/channels/${op.threadId}`)
      if (t.status === 404) return { ok: true, gone: true }
      if (t.status !== 200) return outcome(t, false)
      if (t.json?.parent_id !== st.config.channelId) return { ok: false, outcome: "refused", status: null, words: WORDS.unknownThread }
      const r = await discord("GET", `/channels/${op.threadId}/messages/${op.messageId}`)
      if (r.status === 200) return { ok: true, gone: false }
      if (r.status === 404) return { ok: true, gone: true }
      return outcome(r, false)
    }
    if (op.op === "retitle") {
      if (typeof op.title !== "string" || !op.title.trim() || op.title.length > 100 || !tagsOf(op.tags ?? [])) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
      const mine = await oursOnDiscord(op.threadId, op.threadId, op.webhookId)
      if (mine === null) return { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable }
      if (!mine || mine === "gone") return { ok: false, outcome: "refused", status: null, words: WORDS.notOurs, why: "notOurs" }
      const r = await discord("PATCH", `/channels/${op.threadId}`, { name: op.title.trim(), applied_tags: op.tags ?? [] })
      if (r.status === 200) { const t = st.threads[op.threadId]; if (t) { t.name = op.title.trim(); t.tags = op.tags ?? [] } saveSoon(); return { ok: true, threadId: op.threadId, messageId: op.threadId } }
      return outcome(r, false)
    }
    return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
  }

  // ── Files, emoji and reactions (task 78) ──────────────────────────────────────────────────────
  const safeFileName = (v) => (typeof v === "string" ? v : "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 100) || "file"

  /** One file of the site's own homeserver, read as the bridge (never another server's), at most
   *  FILE_MAX bytes. → { buf } · { tooBig } · { gone } · null (the homeserver did not answer). */
  async function hsMedia(mxc) {
    const m = /^mxc:\/\/([^/\s]+)\/([A-Za-z0-9_-]{1,255})$/.exec(mxc ?? "")
    if (!m || m[1] !== server || !origin || !asToken) return { gone: true }
    let res
    try {
      res = await f(`${origin}/_matrix/client/v1/media/download/${m[1]}/${m[2]}`, { redirect: "error", signal: AbortSignal.timeout(MATRIX_MS), headers: { Authorization: `Bearer ${asToken}` } })
    } catch { return null }
    if (res.status >= 500) return null
    if (res.status !== 200) return { gone: true }
    const buf = await capped(res, media.FILE_MAX).catch(() => undefined)
    if (buf === undefined) return null
    return buf === null ? { tooBig: true } : { buf }
  }

  /** The site's files for one Discord message: each read, sized and typed by its bytes. A file that
   *  is too big or not a carried type is skipped (counted); a homeserver that does not answer makes
   *  the whole send "unreachable" (tried again). → { list:[{name,type,buf}], skipped } · { error }. */
  async function gatherFiles(files) {
    if (files === undefined) return { list: [], skipped: 0 }
    if (!Array.isArray(files) || files.length > media.FILES_MAX) return { error: { ok: false, outcome: "refused", status: null, words: WORDS.shape } }
    const list = []
    let skipped = 0
    for (const x of files) {
      if (!x || typeof x !== "object") return { error: { ok: false, outcome: "refused", status: null, words: WORDS.shape } }
      const got = await hsMedia(x.mxc)
      if (got === null) return { error: { ok: false, outcome: "unreachable", status: null, words: WORDS.hsUnreachable } }
      const type = got.buf ? media.sniff(got.buf) : null
      if (!type) { skipped++; continue }
      list.push({ name: safeFileName(x.name), type, buf: got.buf })
    }
    return { list, skipped }
  }

  /** The Discord server's own custom emoji (name → id), read at most every 10 minutes. */
  let guildEmoji = { at: 0, list: [] }
  async function guildEmojis() {
    if (now() - guildEmoji.at < 600_000) return guildEmoji.list
    const r = await discord("GET", `/guilds/${st.config.guildId}/emojis`)
    if (r.status === 200 && Array.isArray(r.json)) {
      guildEmoji = { at: now(), list: r.json.filter((e) => e && SNOW.test(e.id ?? "") && /^[A-Za-z0-9_]{1,32}$/.test(e.name ?? "")).slice(0, 500).map((e) => ({ id: e.id, name: e.name, animated: e.animated === true })) }
    }
    return guildEmoji.list
  }

  /** A site emote in a message, as the bridge writes one (m2d/converters/event-to-message.js:239-281):
   *  the Discord server's emoji of the same name, else `:name:`. The site marks where each emote is with \uE000<n>\uE001 (`emotes[n]`). */
  async function emotesOut(text, emotes) {
    const t = String(text ?? "")
    const list = Array.isArray(emotes) ? emotes.slice(0, 50) : []
    if (!list.length) return t.replace(/[\uE000\uE001]/g, "")
    const known = await guildEmojis()
    return t.replace(/\uE000(\d{1,2})\uE001/g, (_, n) => {
      const e = list[Number(n)]
      const name = typeof e?.name === "string" && /^[A-Za-z0-9_]{1,32}$/.test(e.name) ? e.name : null
      if (!name) return ""
      const g = known.find((k) => k.name.toLowerCase() === name.toLowerCase())
      // No server emoji: its name. Never a link to the bridge's media route — OOYE's route serves only
      // what OOYE itself registered (a link made here would be dead), and the picture's address
      // comes from the member's own HTML (the second seat's M5).
      return g ? `<${g.animated ? "a" : ""}:${g.name}:${g.id}>` : `:${name}:`
    }).replace(/[\uE000\uE001]/g, "")
  }

  /** A reaction's emoji, as Discord's route names it: a Unicode emoji, or a custom one `name:id`. */
  const reactionPath = (e) => (typeof e?.unicode === "string" && media.unicodeReaction(e.unicode) ? encodeURIComponent(e.unicode)
    : e && SNOW.test(e.id ?? "") && /^[A-Za-z0-9_]{1,32}$/.test(e.name ?? "") ? encodeURIComponent(`${e.name}:${e.id}`) : null)

  /** OWNERSHIP for a reaction: the bot adds and removes ONLY its own reaction (`@me`, standing for
   *  every site reactor, as the bridge does), and only on a message in a post of a forum this relay
   *  was paired with. Removal done only on Discord's 2xx or 404 (ERASE COMPLETION). */
  async function reactOnDiscord(op) {
    // A site emote names only its `name`: the Discord server's emoji of that name, as the bridge
    // does (m2d add-reaction.js); a server without one → not carried (noEmoji), never a guess.
    let emoji = op.emoji
    if (emoji && typeof emoji === "object" && emoji.unicode === undefined && emoji.id === undefined && /^[A-Za-z0-9_]{1,32}$/.test(emoji.name ?? "")) {
      const g = (await guildEmojis()).find((k) => k.name.toLowerCase() === emoji.name.toLowerCase())
      if (!g) return { ok: false, outcome: "refused", status: null, words: WORDS.noEmoji, why: "noEmoji" }
      emoji = { id: g.id, name: g.name }
    }
    const enc = reactionPath(emoji)
    if (!enc || !SNOW.test(op.threadId ?? "") || !SNOW.test(op.messageId ?? "")) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
    const where = await inMirroredForum(op.threadId)
    if (where === null) return { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable }
    if (where === "gone") return op.op === "unreact" ? { ok: true, threadId: op.threadId, messageId: op.messageId } : { ok: false, outcome: "refused", status: 404, words: WORDS.refused }
    if (!where) return { ok: false, outcome: "refused", status: null, words: WORDS.unknownThread }
    const own = `/channels/${op.threadId}/messages/${op.messageId}/reactions/${enc}/@me`
    const r = op.op === "react" ? await discord("PUT", own) : await discord("DELETE", own)
    if (r.status === 204 || r.status === 200 || (op.op === "unreact" && r.status === 404)) return { ok: true, threadId: op.threadId, messageId: op.messageId }
    if (r.status === 400 && r.json?.code === 10014) return { ok: false, outcome: "refused", status: 400, words: WORDS.noEmoji, why: "noEmoji" }
    return outcome(r, false)
  }

  /** Does this Discord person still have this reaction on the message? Discord's own list, read from
   *  just before their id (a READ: never remembered, never a write) — the site's confirmation before
   *  it removes a reaction's copy, as "gone" is for a message. A message gone → false. */
  async function reactedOnDiscord(op) {
    const enc = reactionPath(op.emoji)
    if (!enc || !SNOW.test(op.threadId ?? "") || !SNOW.test(op.messageId ?? "") || !SNOW.test(op.userId ?? "")) return { ok: false, outcome: "refused", status: null, words: WORDS.shape }
    const where = await inMirroredForum(op.threadId)
    if (where === null) return { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable }
    if (where === "gone") return { ok: true, reacted: false }
    if (!where) return { ok: false, outcome: "refused", status: null, words: WORDS.unknownThread }
    const r = await discord("GET", `/channels/${op.threadId}/messages/${op.messageId}/reactions/${enc}?after=${(BigInt(op.userId) - 1n).toString()}&limit=1`)
    if (r.status === 404) return { ok: true, reacted: false }
    if (r.status === 200 && Array.isArray(r.json)) return { ok: true, reacted: r.json[0]?.id === op.userId }
    return outcome(r, false)
  }

  /** Is this message, in a post of the paired forum, one the mirror's own webhook sent? Asked of
   *  Discord: true · false · "gone" (no such message) · null (Discord did not answer). */
  /** Is this message the mirror's own? Asked of Discord, judged by the relay's OWN records only: the
   *  message's webhook is one this relay made (st.hooks), and it is in a post of a forum this relay
   *  has been paired with (st.forums). A webhook id the caller names is never proof; when given it
   *  must also match. → { webhookId } · false · "gone" · null (Discord did not answer). */
  async function oursOnDiscord(threadId, messageId, recorded) {
    if (!SNOW.test(threadId ?? "") || !SNOW.test(messageId ?? "")) return false
    const hook = await ensureWebhook()
    if (!hook || hook.error) return null
    const where = await inMirroredForum(threadId)
    if (where === "gone") return "gone"
    if (where === null) return null
    if (!where) return false
    const r = await discord("GET", `/channels/${threadId}/messages/${messageId}`)
    if (r.status === 404) return "gone"
    if (r.status !== 200 || !r.json) return null
    const by = r.json.webhook_id
    if (!SNOW.test(by ?? "") || !hookIds().includes(by)) return false
    if (recorded !== undefined && recorded !== null && recorded !== by) return false
    return { webhookId: by }
  }

  /** Every post of the paired forum that can have been made since `sinceMs`: the open ones and the
   *  archived (gone quiet) ones, the archive read newest first back past that time. → threads ·
   *  null (a lookup was not answered) · "tooMany" (the bound was reached before that time). */
  async function forumThreadsSince(sinceMs, forum, guild) {
    const a = await discord("GET", `/guilds/${guild}/threads/active`)
    if (a.status !== 200 || !Array.isArray(a.json?.threads)) return null
    const out = a.json.threads.filter((t) => t?.parent_id === forum)
    let before = null
    for (let page = 0; page < ARCHIVE_PAGES; page++) {
      const r = await discord("GET", `/channels/${forum}/threads/archived/public?limit=100${before ? `&before=${encodeURIComponent(before)}` : ""}`)
      if (r.status !== 200 || !Array.isArray(r.json?.threads)) return null
      let reached = false
      for (const t of r.json.threads) {
        const at = Date.parse(t?.thread_metadata?.archive_timestamp ?? "")
        if (!Number.isFinite(at)) return null
        // Archived before the send: made before it too (a post is archived after it is made).
        if (at < sinceMs) { reached = true; continue }
        out.push({ ...t, parent_id: t.parent_id ?? forum })
      }
      if (reached || !r.json.has_more || !r.json.threads.length) return out
      before = r.json.threads.at(-1).thread_metadata.archive_timestamp
    }
    return "tooMany"
  }

  /** A create whose answer was lost: look on Discord for what landed (the webhook's own post with
   *  that title, or its own message with those words, made since the send). Found, it becomes the
   *  kept answer; not found → nothing landed that can be found ({ok: true} with no ids). */
  async function findLost(key, prior) {
    const sent = prior.sent
    const unreachable = { ok: false, outcome: "unreachable", status: null, words: WORDS.unreachable }
    const hook = await ensureWebhook()
    if (!hook || hook.error) return unreachable
    // Older records (none outside the tests) kept no name: such a copy cannot be told from another.
    if (!sent.nameHash) return { ok: false, outcome: "unsure", status: null, words: WORDS.noRecord, why: "noRecord" }
    const snowAt = (ms) => (BigInt(Math.max(ms, Number(DISCORD_EPOCH))) - DISCORD_EPOCH) << 22n
    // The files sent, by size (a record from before task 78 has none: a message with files is no fit).
    const sameSizes = (atts, sizes) => {
      const have = (Array.isArray(atts) ? atts : []).map((a) => Number(a?.size) || 0).sort((x, y) => x - y)
      const want = (Array.isArray(sizes) ? sizes : []).slice().sort((x, y) => x - y)
      return have.length === want.length && have.every((v, i) => v === want[i])
    }
    // The window after the call grows with how long the call was given (a send with files).
    const afterMs = typeof sent.deadline === "number" && sent.deadline > 0 ? lostAfterMs(sent.deadline) : LOST_AFTER_MS
    const since = String(snowAt(sent.at - LOST_BEFORE_MS)), until = snowAt(sent.at + afterMs + 1) - 1n
    // A candidate is the copy only if it fits ALL of the send: the mirror's own webhook (ownership),
    // made inside the send's window, under the name it was sent with, with its words.
    const fits = (msg) => SNOW.test(msg?.id ?? "") && BigInt(msg.id) >= BigInt(since) && BigInt(msg.id) <= until
      && hookIds().includes(msg?.webhook_id) && sentHash(msg?.author?.username ?? "", "") === sent.nameHash
      // What Discord stored, fingerprinted by the same function as what was sent (B1); a record from
      // before the fingerprint: its words' hash and its files' sizes.
      && (sent.fp ? media.fingerprint(msg) === sent.fp : sentHash("", msg?.content ?? "") === sent.hash && sameSizes(msg?.attachments, sent.sizes))
    let found = null
    // ERASE COMPLETION: every lookup must have been answered (200), over every place the copy can
    // be, for "not there" to be true.
    const ambiguous = { ok: false, outcome: "unsure", status: null, words: WORDS.ambiguous, why: "ambiguous" }
    if (sent.op === "post") {
      // The forum it was SENT to (a later pairing does not move it); an older record: the current one.
      const forum = sent.forum ?? st.config.channelId, guild = sent.guild ?? st.config.guildId
      const threads = await forumThreadsSince(sent.at - LOST_BEFORE_MS, forum, guild)
      if (threads === null) return unreachable
      if (threads === "tooMany") return { ok: false, outcome: "unsure", status: null, words: WORDS.tooMany, why: "tooMany" }
      // The send decides (a Discord mod may rename the post); the title only breaks a tie when it
      // matches — it never prevents a unique match and never creates one.
      const matches = []
      for (const t of threads) {
        if (t?.parent_id !== forum || !SNOW.test(t.id ?? "") || BigInt(t.id) < BigInt(since) || BigInt(t.id) > until) continue
        const m = await discord("GET", `/channels/${t.id}/messages/${t.id}`)
        if (m.status === 404) continue
        if (m.status !== 200) return unreachable
        if (fits({ ...m.json, id: t.id })) matches.push({ t, webhookId: m.json.webhook_id })
      }
      const titled = matches.filter((x) => sent.titleHash && sentHash(x.t.name ?? "", "") === sent.titleHash)
      const one = matches.length === 1 ? matches[0] : titled.length === 1 ? titled[0] : null
      if (matches.length > 1 && !one) return ambiguous
      if (one) found = { threadId: one.t.id, messageId: one.t.id, webhookId: one.webhookId }
    } else if (SNOW.test(sent.threadId ?? "")) {
      let after = since, done = false
      // Read to the end even after a match: a second one with the same words makes it ambiguous.
      for (let page = 0; page < MESSAGE_PAGES && !done; page++) {
        const r = await discord("GET", `/channels/${sent.threadId}/messages?after=${after}&limit=100`)
        // The post is gone (404): so is the copy.
        if (r.status === 404) { done = true; break }
        if (r.status !== 200 || !Array.isArray(r.json)) return unreachable
        const ms = r.json.filter(fits)
        // Two of the mirror's own messages with the same words since the send: which is the copy
        // cannot be told — never a guess.
        if (ms.length > 1 || (ms.length === 1 && found)) return ambiguous
        if (ms.length === 1) found = { threadId: sent.threadId, messageId: ms[0].id, webhookId: ms[0].webhook_id }
        const ids = r.json.map((x) => x?.id).filter((x) => SNOW.test(x ?? ""))
        // The page reached past the window: nothing later can be the copy (the search is complete).
        if (r.json.length < 100 || !ids.length || ids.some((x) => BigInt(x) > until)) done = true
        else after = ids.reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b))
      }
      if (!done) return { ok: false, outcome: "unsure", status: null, words: WORDS.tooMany, why: "tooMany" }
    }
    // The search finished: the hash goes, found or not.
    rememberCreate(`d:${key}`, found ? { ok: true, ...found } : { ok: false, outcome: "unsure", status: null, words: WORDS.unsure })
    save()
    return found ? { ok: true, ...found } : { ok: true }
  }

  /** The Discord servers the bridge itself links (its own record, read only); undefined if unreadable. */
  function linkedGuilds() {
    let db
    try {
      const { DatabaseSync } = require("node:sqlite")
      db = new DatabaseSync(path.join(o.data, "ooye.db"), { readOnly: true })
      return db.prepare("SELECT guild_id FROM guild_space").all().map((r) => r.guild_id)
    } catch { return undefined } finally { try { db?.close() } catch { /* closed */ } }
  }

  /** The forum channels of a Discord server the bot can see, with their tags. */
  async function channels(guild) {
    if (!SNOW.test(guild ?? "")) return null
    const r = await discord("GET", `/guilds/${guild}/channels`)
    if (r.status !== 200 || !Array.isArray(r.json)) return null
    return r.json.filter((c) => c && c.type === 15 && SNOW.test(c.id ?? "")).slice(0, 200).map((c) => ({
      id: c.id, name: str(c.name, 100),
      tags: (Array.isArray(c.available_tags) ? c.available_tags : []).filter((t) => t && SNOW.test(t.id ?? "")).slice(0, 20).map((t) => ({ id: t.id, name: str(t.name, 20) })),
    }))
  }

  // ── Matrix, as the bridge's own accounts ───────────────────────────────────────────────────────
  async function hs(method, p, { as, body, raw, type } = {}) {
    if (!origin || !asToken) return { status: null }
    const sep = p.includes("?") ? "&" : "?"
    let res
    try {
      res = await f(`${origin}${p}${as ? `${sep}user_id=${encodeURIComponent(as)}` : ""}`, {
        method, redirect: "error", signal: AbortSignal.timeout(MATRIX_MS),
        headers: { Authorization: `Bearer ${asToken}`, ...(raw ? { "Content-Type": type } : body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(raw ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch { return { status: null } }
    const buf = await capped(res, ANSWER_MAX).catch(() => null)
    if (buf === null) return { status: null }
    let json = null
    try { json = buf.length ? JSON.parse(buf.toString("utf8")) : null } catch { /* status only */ }
    return { status: res.status, json }
  }

  /** The account OOYE uses for this Discord person: its own record, else claimed in OOYE's `sim`
   *  table the way OOYE claims one (so OOYE later finds it and never makes a second). */
  function simFor(user, alsoTaken = new Set()) {
    let DatabaseSync
    try { ({ DatabaseSync } = require("node:sqlite")) } catch { return null }
    let db
    try {
      db = new DatabaseSync(path.join(o.data, "ooye.db"))
      db.exec("PRAGMA busy_timeout = 5000")
      const row = db.prepare("SELECT mxid FROM sim WHERE user_id = ?").get(user.id)
      if (row && typeof row.mxid === "string") return { mxid: row.mxid, claimed: false }
      if (!prefix || !server) return null
      db.exec("BEGIN IMMEDIATE")
      try {
        const base = downcaseUsername(user, includeId)
        const taken = new Set([...alsoTaken, ...db.prepare("SELECT sim_name FROM sim WHERE sim_name LIKE ? ESCAPE '@'").all(`${base}%`).map((r) => r.sim_name)])
        const name = simNameFor(user, taken, includeId)
        const mxid = `@${prefix}${name}:${server}`
        db.prepare("INSERT INTO sim (user_id, username, sim_name, mxid) VALUES (?, ?, ?, ?)").run(user.id, String(user.username), name, mxid)
        db.exec("COMMIT")
        return { mxid, claimed: true, localpart: `${prefix}${name}` }
      } catch (e) { db.exec("ROLLBACK"); throw e }
    } catch (e) {
      log(`could not read or claim a bridge account: ${e && e.code ? e.code : "database"}`)
      return null
    } finally { try { db?.close() } catch { /* closed */ } }
  }

  /** The account OOYE records for a Discord person, read only: its id, null (none yet), or
   *  undefined (the record could not be read: the site then holds the person's posts). */
  function simLookup(userId) {
    let db
    try {
      const { DatabaseSync } = require("node:sqlite")
      db = new DatabaseSync(path.join(o.data, "ooye.db"), { readOnly: true })
      db.exec("PRAGMA busy_timeout = 5000")
      const row = db.prepare("SELECT mxid FROM sim WHERE user_id = ?").get(userId)
      return row && typeof row.mxid === "string" ? row.mxid : null
    } catch { return undefined } finally { try { db?.close() } catch { /* closed */ } }
  }

  function unclaim(userId) {
    try {
      const { DatabaseSync } = require("node:sqlite")
      const db = new DatabaseSync(path.join(o.data, "ooye.db"))
      db.exec("PRAGMA busy_timeout = 5000")
      db.prepare("DELETE FROM sim WHERE user_id = ?").run(userId)
      db.close()
    } catch { /* the next claim reads the row and reuses it */ }
  }

  async function avatarMxc(author) {
    if (!SNOW.test(author.id) || typeof author.avatar !== "string" || !/^(a_)?[0-9a-f]{32}$/.test(author.avatar)) return null
    const k = `${author.id}:${author.avatar}`
    if (st.avatars[k]) return st.avatars[k]
    let buf
    try {
      const res = await f(`${CDN}/avatars/${author.id}/${author.avatar}.png?size=128`, { redirect: "error", signal: AbortSignal.timeout(REST_MS), headers: { "User-Agent": UA } })
      if (!res.ok) return null
      buf = await capped(res, AVATAR_MAX)
    } catch { return null }
    if (!buf || !buf.length) return null
    const up = await hs("POST", "/_matrix/media/v3/upload?filename=avatar.png", { as: botMxid, raw: buf, type: "image/png" })
    const mxc = up.status === 200 && typeof up.json?.content_uri === "string" && up.json.content_uri.startsWith("mxc://") ? up.json.content_uri : null
    if (mxc) { st.avatars[k] = mxc; const ks = Object.keys(st.avatars); if (ks.length > 2000) delete st.avatars[ks[0]]; saveSoon() }
    return mxc
  }

  /** The person's account, registered and in the room under their Discord name and picture. */
  async function puppet(author, nameOk = true) {
    let sim = simFor(author)
    const tried = new Set()
    // A NEW claim registers a fresh account; an account already on the homeserver under that name
    // (OOYE's database rebuilt, or another claim at the same instant) is someone else's: the next name.
    let ready = !!sim && !sim.claimed
    for (let i = 0; sim?.claimed && !ready && i < 5; i++) {
      const r = await hs("POST", "/_matrix/client/v3/register", { body: { type: "m.login.application_service", inhibit_login: true, username: sim.localpart } })
      if (r.status === 200) { ready = true; break }
      unclaim(author.id)
      if (r.json?.errcode !== "M_USER_IN_USE") return null
      tried.add(sim.localpart.slice(prefix.length))
      sim = simFor(author, tried)
      if (sim && !sim.claimed) ready = true
    }
    if (!sim || !ready) { if (sim?.claimed) unclaim(author.id); return null }
    const room = st.config.roomId
    const hub = st.config.hubId
    // The site's word filter decides whether the Discord name may be shown here (else the neutral one).
    const name = nameOk ? (str(author.nick || author.globalName || author.username, 100) || FALLBACK_NAME) : FALLBACK_NAME
    const avatar = await avatarMxc(author)
    const look = `${room}|${name}|${avatar ?? ""}`
    if (st.joined[sim.mxid] === look) return sim.mxid
    // The forum room lets in members of the community's main space; the bridge's bot seats the person there first.
    if (hub && ROOM.test(hub)) {
      await hs("POST", `/_matrix/client/v3/rooms/${encodeURIComponent(hub)}/invite`, { as: botMxid, body: { user_id: sim.mxid } })
      const j = await hs("POST", `/_matrix/client/v3/join/${encodeURIComponent(hub)}`, { as: sim.mxid, body: {} })
      if (j.status !== 200) return null
    }
    const j = await hs("POST", `/_matrix/client/v3/join/${encodeURIComponent(room)}`, { as: sim.mxid, body: {} })
    if (j.status !== 200) return null
    const m = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/state/m.room.member/${encodeURIComponent(sim.mxid)}`,
      { as: sim.mxid, body: { membership: "join", displayname: name, ...(avatar ? { avatar_url: avatar } : {}) } })
    if (m.status !== 200) return null
    st.joined[sim.mxid] = look
    const ks = Object.keys(st.joined); if (ks.length > 5000) delete st.joined[ks[0]]
    saveSoon()
    return sim.mxid
  }

  const txn = (key) => `bbforum.${crypto.createHash("sha256").update(key).digest("hex").slice(0, 40)}`
  const seen = (discordMessageId) => st.events.find((e) => (e.kind === "post" && e.threadId === discordMessageId) || (e.kind === "comment" && e.messageId === discordMessageId)) ?? null

  /** The site's Matrix-side request → an answer. */
  async function matrixOp(op) {
    if (!op || typeof op !== "object" || !KEY.test(op.key ?? "") || !SNOW.test(op.discordMessageId ?? "")) return { ok: false, outcome: "refused", words: WORDS.shape }
    const prior = doneGet(`m:${op.key}`)
    if (prior) return prior
    return held(`m:${op.key}`, () => matrixOpChecked(op))
  }

  async function matrixOpChecked(op) {
    const prior = doneGet(`m:${op.key}`)
    if (prior) return prior
    if (!st.config?.on || !st.config.roomId) return { ok: false, outcome: "unreachable", words: WORDS.off }
    const answer = await matrixOpOnce(op)
    if (answer.ok || answer.outcome === "refused") { remember(otherMap, "doneOther", DONE_MAX, `m:${op.key}`, answer); save() }
    return answer
  }

  async function matrixOpOnce(op) {
    const room = st.config.roomId
    const c = op.content
    const size = c === undefined ? 0 : Buffer.byteLength(JSON.stringify(c))
    if (op.op === "react") return reactOnMatrix(op)
    if (op.op === "post" || op.op === "comment") {
      const found = seen(op.discordMessageId)
      // A message Discord deleted (its record forgotten) is never written.
      const ev = found && !found.forgotten ? found : null
      // Gone from the list (kept past the longest a write for it can come, or pushed out at the cap):
      // said so, so the site can show why — never a bare refusal (B2).
      if (!ev && st.expired.includes(op.discordMessageId)) return { ok: false, outcome: "refused", words: WORDS.expired, why: "expired" }
      if (!ev || ev.kind !== op.op) return { ok: false, outcome: "refused", words: WORDS.unknownMessage }
      if (!c || typeof c !== "object" || c.msgtype !== "m.text" || typeof c.body !== "string" || size > CONTENT_MAX || c.formatted_body !== undefined) return { ok: false, outcome: "refused", words: WORDS.shape }
      const rel = c["m.relates_to"]
      if (op.op === "post" ? rel !== undefined : !(rel && rel.rel_type === "m.thread" && EVENT.test(rel.event_id ?? ""))) return { ok: false, outcome: "refused", words: WORDS.shape }
      if (rel?.["m.in_reply_to"] !== undefined && !EVENT.test(rel["m.in_reply_to"]?.event_id ?? "")) return { ok: false, outcome: "refused", words: WORDS.shape }
      const mxid = await puppet(ev.author, op.safeName !== false)
      if (!mxid) return { ok: false, outcome: "unreachable", words: WORDS.noAccount }
      // The files carried: ONLY the ones Discord itself sent with this message (the relay's own
      // record), fetched from Discord's file servers alone, typed by their bytes (task 78).
      const carried = await carryFiles(ev, op.files, mxid, op.key)
      // Each file's address, so the site keeps it (and removes it with the message) — also on a
      // failure: the uploads are kept for the retry, and the site removes them if none comes.
      const mediaOfList = (list) => list.map((x) => ({ id: x.id, mxc: x.mxc, size: x.size }))
      if (carried.error) {
        if (carried.error.outcome === "refused") await dropUnheld((u) => u.key === op.key)
        return carried.error
      }
      // Discord's custom emoji, as the bridge writes them (the bridge's own emoji table).
      const html = media.withEmoji(c.body, await emojiPictures(ev, op.emoji)).html
      const words = { ...c, ...(html ? { format: "org.matrix.custom.html", formatted_body: html } : {}) }
      if (!c.body.trim() && !carried.list.length) return { ok: false, outcome: "refused", words: WORDS.shape }
      // One Discord message → the site's own family: the words are the first file's caption (or the
      // text event when there are none); each later file is a bare media event after it, pointing at
      // it with a real (non-fallback) reply, in the post's thread.
      const first = carried.list.length ? { ...words, ...mediaFields(carried.list[0], c.body.trim() ? c.body : carried.list[0].name) } : words
      // What an earlier try of THIS request already wrote (kept in the state file, so a restart
      // continues too): the first event and each later file's event, by transaction id.
      const prog = st.partial[op.key] && typeof st.partial[op.key] === "object" ? st.partial[op.key] : null
      let firstId = prog && EVENT.test(prog.firstId ?? "") ? prog.firstId : null
      if (!firstId) {
        // Whether THIS is the first file's first send ever: only then may a refusal of it clear its
        // mark. An earlier send of it that got no answer may have made an event (the same transaction
        // id answers with that event; a later refusal does not prove there is none), so its upload is
        // never swept once it has been sent.
        const firstFresh = carried.list.length > 0 && attempted(carried.list[0].mxc) === false
        if (carried.list.length && !markAttempt(carried.list[0].mxc)) return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable }
        const r = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn(op.key)}`, { as: mxid, body: first })
        if (!(r.status === 200 && EVENT.test(r.json?.event_id ?? ""))) {
          const no = r.status === null || r.status >= 500 || r.status === 429 ? { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable } : { ok: false, outcome: "refused", words: WORDS.hsRefused }
          // Refused outright on its first send: no event was made — that mark goes, and the uploads no
          // send ever went out with may be swept. A file sent before (no answer then) keeps its mark.
          if (no.outcome === "refused") { if (firstFresh) clearAttempt(carried.list[0].mxc); await dropUnheld((u) => u.key === op.key) }
          return no
        }
        firstId = r.json.event_id
        // The same transaction id on a retry: the homeserver answers with this same event.
        if (carried.list.length && !wrote(firstId, carried.list[0].mxc, mxid)) return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable }
        if (carried.list.length > 1) {
          st.partial[op.key] = { firstId, mxid, parts: [], at: now() }
          const keys = Object.keys(st.partial)
          if (keys.length > PARTIAL_MAX) for (const k of keys.slice(0, keys.length - PARTIAL_MAX)) delete st.partial[k]
          save()
        }
      }
      const threadRoot = op.op === "post" ? firstId : rel.event_id
      const parts = Array.isArray(prog?.parts) ? prog.parts.filter((x) => EVENT.test(x ?? "")) : []
      for (let n = 1 + parts.length; n < carried.list.length; n++) {
        const x = carried.list[n]
        const part = { ...mediaFields(x, x.description || x.name), "m.relates_to": { rel_type: "m.thread", event_id: threadRoot, is_falling_back: false, "m.in_reply_to": { event_id: firstId } } }
        if (!markAttempt(x.mxc)) return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable, partial: { eventId: firstId, as: mxid, parts: [...parts], media: mediaOfList(carried.list.slice(0, 1 + parts.length)) } }
        const pr = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn(`${op.key}:${n}`)}`, { as: mxid, body: part })
        // Half done: what was written is said (the site records it at once, so a removal on Discord
        // removes it), and the next try continues from here, under the same transaction ids.
        if (!(pr.status === 200 && EVENT.test(pr.json?.event_id ?? ""))) {
          return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable, partial: { eventId: firstId, as: mxid, parts: [...parts], media: mediaOfList(carried.list.slice(0, 1 + parts.length)) } }
        }
        if (!wrote(pr.json.event_id, x.mxc, mxid)) return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable, partial: { eventId: firstId, as: mxid, parts: [...parts], media: mediaOfList(carried.list.slice(0, 1 + parts.length)) } }
        parts.push(pr.json.event_id)
        st.partial[op.key] = { firstId, mxid, parts: [...parts], at: now() }
        save()
      }
      delete st.partial[op.key]
      remember(sentMap, "sent", SENT_MAX, op.discordMessageId, { eventId: firstId, mxid, kind: op.op })
      save()
      return { ok: true, eventId: firstId, as: mxid, ...(op.files !== undefined ? { parts, skipped: carried.skipped, media: mediaOfList(carried.list) } : {}) }
    }
    // The site's own record names the event and the account it was written as; the homeserver
    // confirms both (the event is in the paired room, sent by that bridge account) — no memory here.
    const mine = await writtenAs(op.eventId, op.as)
    if (mine === null) return { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable }
    if (!mine) return { ok: false, outcome: "refused", words: WORDS.notOurs, why: "notOurs" }
    if (op.op === "edit") {
      const rel = c?.["m.relates_to"]
      if (!c || c.msgtype !== "m.text" || size > CONTENT_MAX || rel?.rel_type !== "m.replace" || rel.event_id !== mine.eventId || !c["m.new_content"] || typeof c["m.new_content"] !== "object") return { ok: false, outcome: "refused", words: WORDS.shape }
      // The words of a captioned picture: the caption is edited the Matrix way (MSC2530) — the media
      // fields stay, only body changes; a picture itself is never edited (as the bridge).
      const was = mine.content
      const isMedia = typeof was?.msgtype === "string" && was.msgtype !== "m.text" && typeof was.url === "string"
      const fresh = c["m.new_content"]
      const keep = isMedia ? { msgtype: was.msgtype, url: was.url, ...(was.filename ? { filename: was.filename } : {}), ...(was.info ? { info: was.info } : {}) } : {}
      const body = isMedia ? { ...c, ...keep, body: c.body, "m.new_content": { ...fresh, ...keep, body: typeof fresh.body === "string" && fresh.body.trim() ? fresh.body : (was.filename || "file") } } : c
      const r = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn(op.key)}`, { as: mine.mxid, body })
      if (r.status === 200 && EVENT.test(r.json?.event_id ?? "")) {
        // Mirrored: the earlier words of this message are no longer needed here.
        const all = st.events.filter((e) => e.messageId === op.discordMessageId || (e.kind === "post" && e.threadId === op.discordMessageId))
        for (const e of all.slice(0, -1)) { if (typeof e.content === "string") e.content = "" }
        saveSoon()
        return { ok: true, eventId: r.json.event_id, as: mine.mxid }
      }
      return r.status === null || r.status >= 500 || r.status === 429 ? { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable } : { ok: false, outcome: "refused", words: WORDS.hsRefused }
    }
    if (op.op === "redact") {
      const r = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/redact/${encodeURIComponent(mine.eventId)}/${txn(op.key)}`, { as: mine.mxid, body: { reason: "Removed on Discord" } })
      if (r.status === 200) return { ok: true, eventId: mine.eventId, as: mine.mxid }
      return r.status === null || r.status >= 500 || r.status === 429 ? { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable } : { ok: false, outcome: "refused", words: WORDS.hsRefused }
    }
    return { ok: false, outcome: "refused", words: WORDS.shape }
  }

  /** {eventId, mxid} when `eventId` in the paired room was sent by `as`, one of the bridge's accounts;
   *  false when not; null when the homeserver did not answer. */
  async function writtenAs(eventId, as) {
    if (!EVENT.test(eventId ?? "") || typeof as !== "string" || !prefix || !server || !as.startsWith(`@${prefix}`) || !as.endsWith(`:${server}`) || as === botMxid) return false
    const r = await hs("GET", `/_matrix/client/v3/rooms/${encodeURIComponent(st.config.roomId)}/event/${encodeURIComponent(eventId)}`, { as })
    if (r.status === null || r.status >= 500) return null
    return r.status === 200 && r.json?.sender === as && r.json?.event_id === eventId ? { eventId, mxid: as, content: r.json.content ?? null } : false
  }

  /** A carried file's Matrix fields, as the bridge writes them (d2m message-to-event.js:176-239). */
  const mediaFields = (x, body) => ({
    msgtype: media.kindOf(x.type), url: x.mxc, body, filename: x.name,
    info: { mimetype: x.type, size: x.size, ...(media.kindOf(x.type) !== "m.file" && x.width && x.height ? { w: x.width, h: x.height } : {}) },
  })

  /** Uploads already made for a message's file, kept in the state file (a retry or a restart
   *  re-uses one, never uploads again): k = `<request key>:<Discord file id>`. */
  /** A reused upload must be this same account's (the reviewer's S1: an edited state file cannot hand
   *  one account's write another account's — or another event's — file). */
  const uploadOf = (k, mxid) => st.uploads.find((u) => u.k === k && u.as === mxid) ?? null
  const keepUpload = (u) => {
    st.uploads.push(u)
    // Past their keep (or the list's bound), the relay removes any it never put in an event, itself.
    const cutoff = now() - UPLOAD_KEEP_MS
    const old = new Set(st.uploads.filter((x) => x.at < cutoff).concat(st.uploads.slice(0, Math.max(0, st.uploads.length - UPLOADS_MAX))))
    if (old.size) dropUnheld((x) => old.has(x)).catch(() => {}).finally(() => { st.uploads = st.uploads.filter((x) => !old.has(x)); save() })
    save()
  }
  /** The files Discord sent with a seen message that the site asked to carry (by attachment id):
   *  each fetched from Discord's file servers ONLY (the address rule), at most FILE_MAX, typed by its
   *  bytes, uploaded to the homeserver as the author's bridge account. → { list, skipped } · { error }. */
  async function carryFiles(ev, ids, mxid, key) {
    if (ids === undefined) return { list: [], skipped: 0 }
    if (!Array.isArray(ids) || ids.length > media.FILES_MAX) return { error: { ok: false, outcome: "refused", words: WORDS.shape } }
    const byId = new Map((Array.isArray(ev.files) ? ev.files : []).map((x) => [x.id, x]))
    const list = []
    let skipped = 0
    for (const id of ids) {
      const x = byId.get(id)
      if (!x) return { error: { ok: false, outcome: "refused", words: WORDS.unknownMessage } }
      const k = `${key}:${id}`
      let up = uploadOf(k, mxid)
      if (!up) {
        if (!media.cdnAllowed(x.url, CDN === "https://cdn.discordapp.com" ? null : CDN) || !(x.size > 0 && x.size <= media.FILE_MAX)) { skipped++; continue }
        let buf
        try {
          const res = await f(x.url, { redirect: "error", signal: AbortSignal.timeout(REST_MS), headers: { "User-Agent": UA } })
          if (res.status >= 500) return { error: { ok: false, outcome: "unreachable", words: WORDS.unreachable } }
          if (!res.ok) { skipped++; continue }
          buf = await capped(res, media.FILE_MAX)
        } catch { return { error: { ok: false, outcome: "unreachable", words: WORDS.unreachable } } }
        const type = buf ? media.sniff(buf) : null
        if (!type) { skipped++; continue }
        const name = safeFileName(x.filename)
        const u = await hs("POST", `/_matrix/media/v3/upload?filename=${encodeURIComponent(name)}`, { as: mxid, raw: buf, type })
        if (!(u.status === 200 && typeof u.json?.content_uri === "string" && u.json.content_uri.startsWith("mxc://"))) return { error: { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable } }
        up = { k, key, id, at: now(), mxc: u.json.content_uri, as: mxid, messageId: ev.messageId ?? ev.threadId ?? null, threadId: ev.threadId ?? null,
          type, size: buf.length, name, width: x.width ?? null, height: x.height ?? null, description: x.description ?? null }
        keepUpload(up)
      }
      list.push(up)
    }
    return { list, skipped }
  }

  /** The bridge's emoji table: written ONLY with the shape this relay knows (a bridge upgrade that
   *  changes it fails closed — `emojiTable` says so on the card), and ONLY with INSERT OR IGNORE: a
   *  row the bridge wrote is never changed. → the mxc of each of `ids` the message names. */
  let emojiTable = "unread"
  async function emojiPictures(ev, ids) {
    const named = new Map((Array.isArray(ev.emoji) ? ev.emoji : []).map((e) => [e.id, e]))
    const want = (Array.isArray(ids) ? ids : []).slice(0, 20).map((id) => named.get(id)).filter(Boolean)
    if (!want.length) return []
    // Only the Discord server's OWN emoji are fetched and written, under the name Discord's API
    // gives (OOYE looks emoji up by name, m2d/converters/emoji.js: a typed name must never shadow
    // one); a row the bridge already has is reused. Another server's emoji shows as its :name:.
    const ours = new Map((await guildEmojis()).map((g) => [g.id, g]))
    let db
    try {
      const { DatabaseSync } = require("node:sqlite")
      db = new DatabaseSync(path.join(o.data, "ooye.db"))
      db.exec("PRAGMA busy_timeout = 5000")
      if (!media.emojiTableOk(db)) { emojiTable = "unknown shape"; return [] }
      emojiTable = "ok"
      const out = []
      for (const e of want) {
        let row = db.prepare("SELECT mxc_url FROM emoji WHERE emoji_id = ?").get(e.id)
        const g = ours.get(e.id)
        if (!row && !g) continue
        if (!row) {
          let buf
          try {
            const res = await f(`${CDN}/emojis/${g.id}.webp${g.animated ? "?animated=true" : ""}`, { redirect: "error", signal: AbortSignal.timeout(REST_MS), headers: { "User-Agent": UA } })
            if (!res.ok) continue
            buf = await capped(res, AVATAR_MAX)
          } catch { continue }
          if (!buf || media.sniff(buf) !== "image/webp") continue
          const u = await hs("POST", `/_matrix/media/v3/upload?filename=${encodeURIComponent(`${g.name}.webp`)}`, { as: botMxid, raw: buf, type: "image/webp" })
          if (!(u.status === 200 && typeof u.json?.content_uri === "string" && u.json.content_uri.startsWith("mxc://"))) continue
          db.prepare("INSERT OR IGNORE INTO emoji (emoji_id, name, animated, mxc_url) VALUES (?, ?, ?, ?)").run(g.id, g.name, g.animated ? 1 : 0, u.json.content_uri)
          row = db.prepare("SELECT mxc_url FROM emoji WHERE emoji_id = ?").get(e.id)
        }
        if (row && typeof row.mxc_url === "string") out.push({ name: e.name, mxc: row.mxc_url })
      }
      return out
    } catch (err) {
      emojiTable = `unreadable (${err && err.code ? err.code : "database"})`
      return []
    } finally { try { db?.close() } catch { /* closed */ } }
  }

  /** The media janitor (janitor.js): its own process and user, the ONE holder of the homeserver
   *  admin token — the relay holds none, in its process or its files. It is asked over its socket
   *  (BB_JANITOR_SOCKET) for one thing: remove THIS file, uploaded by THIS bridge account. No socket:
   *  the removal is off (the site's card says files cannot be deleted yet). */
  const JANITOR_SOCKET = process.env.BB_JANITOR_SOCKET || "/run/janitor/janitor.sock"
  const janitorOn = () => { try { return fs.statSync(JANITOR_SOCKET).isSocket() } catch { return false } }
  const JANITOR_ANSWERS = new Set(["deleted", "gone", "notOurs", "limited", "unreachable", "off", "notAllowed", "unsupported"])
  const janitorAsk = (body) => new Promise((resolve) => {
    const http = require("node:http")
    const req = http.request({ socketPath: JANITOR_SOCKET, method: "POST", path: "/", headers: { "Content-Type": "application/json" }, timeout: MATRIX_MS }, (res) => {
      let t = ""
      res.setEncoding("utf8")
      res.on("data", (c) => { if (t.length < 4096) t += c })
      res.on("end", () => { let o = null; try { o = JSON.parse(t)?.outcome } catch { /* not an answer */ } resolve(JANITOR_ANSWERS.has(o) ? o : "unreachable") })
    })
    req.on("timeout", () => req.destroy())
    // Not connected at all (no janitor, a dead one's socket, a wrong group): certainly nothing was
    // done — "off", and it is not offered until it answers again. Anything after sending: unknown.
    req.on("error", (e) => {
      if (["ECONNREFUSED", "ENOENT", "EACCES", "ENOTSOCK"].includes(e?.code)) { janitorView = null; janitorViewAt = now(); resolve("off") }
      else resolve("unreachable")
    })
    // Its counts changed: the next status asks afresh.
    req.on("close", () => { janitorStale = true })
    req.end(JSON.stringify(body))
  })
  /** The janitor's own read-only view (GET /status), checked field by field: what it takes the
   *  bridge's accounts to be, its cap and when it was last hit, its outcomes of the last hour and day.
   *  Asked in the background (janitorEvery; status() stays synchronous); null while unknown. */
  const JANITOR_OUTCOMES = ["deleted", "gone", "notOurs", "limited", "notAllowed", "unsupported", "unreachable", "off"]
  let janitorView = null
  let janitorViewAt = 0
  let janitorViewing = false
  const janitorRead = () => new Promise((resolve) => {
    const http = require("node:http")
    const req = http.request({ socketPath: JANITOR_SOCKET, method: "GET", path: "/status", timeout: MATRIX_MS }, (res) => {
      let t = ""
      res.setEncoding("utf8")
      res.on("data", (c) => { if (t.length < 8192) t += c })
      res.on("end", () => { let j = null; try { j = JSON.parse(t) } catch { /* not an answer */ } resolve(res.statusCode === 200 ? j : null) })
    })
    req.on("timeout", () => req.destroy())
    req.on("error", () => resolve(null))
    req.end()
  })
  const counts = (o) => Object.fromEntries(JANITOR_OUTCOMES.map((k) => [k, Number.isInteger(o?.[k]) && o[k] >= 0 ? Math.min(o[k], 1e6) : 0]))
  const janitorShape = (j) => {
    if (!j || typeof j !== "object") return null
    const a = j.accounts && typeof j.accounts === "object" ? j.accounts : null
    const str = (x, n) => (typeof x === "string" && x.length <= n ? x : null)
    return {
      ready: j.ready === true,
      accounts: a ? { bot: str(a.bot, 300), server: str(a.server, 300), usersExclusive: a.usersExclusive === true,
        userPatterns: Array.isArray(a.userPatterns) ? a.userPatterns.filter((x) => typeof x === "string" && x.length <= 300).slice(0, 4) : [] } : null,
      accountsProblem: str(j.accountsProblem, 200),
      cap: Number.isInteger(j.cap) && j.cap > 0 ? j.cap : null,
      capHitAt: Number.isFinite(j.capHitAt) ? j.capHitAt : null,
      hour: counts(j.hour), day: counts(j.day),
    }
  }
  /** Ask the janitor's status now (one at a time). The view is null when it did not answer — a socket
   *  that exists but cannot be connected to (a wrong group, a dead janitor) is "not there". */
  let janitorAsking = null
  const janitorRefresh = () => {
    if (!janitorOn()) { janitorView = null; janitorViewAt = now(); return Promise.resolve() }
    janitorStale = false
    janitorAsking ??= janitorRead().then((j) => { janitorView = janitorShape(j); janitorViewAt = now() }).finally(() => { janitorAsking = null })
    return janitorAsking
  }
  /** How often it is asked: every 5 s while it answers, every 2 s while it does not (so a janitor
   *  started after the bridge is offered within seconds). */
  let janitorStale = false
  const janitorEvery = () => (janitorStale ? 0 : janitorView ? 5_000 : 2_000)
  /** Is the janitor there — did it answer over its socket lately (asked now if not)? */
  const janitorUp = async () => {
    if (now() - janitorViewAt > janitorEvery()) await janitorRefresh()
    return janitorView !== null
  }
  /** The last answer, for the synchronous status (a fresh one is asked in the background). */
  const janitorKnownUp = () => janitorView !== null && now() - janitorViewAt < 60_000
  const janitorNow = () => {
    if (!janitorViewing && now() - janitorViewAt > janitorEvery()) {
      janitorViewing = true
      janitorRefresh().finally(() => { janitorViewing = false })
    }
    if (!janitorKnownUp()) return null
    // Does the janitor take the bridge's accounts to be what the bridge's own registration says?
    // (The relay reads the registration; the janitor, by design, cannot.) A difference shows on the
    // site's card and Doctor instead of files quietly waiting by hand.
    const { accounts, usersExclusive } = require("./door.js")
    const mine = accounts(reg)
    const v = janitorView.accounts
    const matches = !!v && v.bot === mine.bot && v.server === mine.server && v.usersExclusive === usersExclusive(reg)
      && JSON.stringify(v.userPatterns) === JSON.stringify(mine.userPatterns)
    return { ...janitorView, matches }
  }
  /** Is this one of the bridge's OWN Discord accounts — its registration's exclusive namespace, the
   *  SAME registration fact the door reports (door.js accounts / usersExclusive: one definition) — and
   *  not its bot (whose uploads are the bridge's emoji, avatars and stickers: never the mirror's)? */
  const ownGhost = (mxid) => {
    const { accounts, usersExclusive } = require("./door.js")
    const a = accounts(reg)
    if (typeof mxid !== "string" || !a.server || mxid === a.bot || !usersExclusive(reg)) return false
    return a.userPatterns.some((r) => { try { return new RegExp(`^(?:${r})$`).test(mxid) } catch { return false } }) && mxid.endsWith(`:${a.server}`)
  }
  /** The ONE removal of a file the relay copied from Discord (POST /v1/forum/media/delete). The relay
   *  checks what only it can: its own record wrote THIS file into THIS event as THIS bridge account
   *  (one of its own, never the bot), and the file is in no OTHER event of its record (one file, one
   *  event: the reviewer's S1); the event, read from the homeserver, was sent by that account and,
   *  while not redacted, still names the file. Then it asks the janitor, which checks for itself that
   *  the homeserver says that same account uploaded it, and deletes. A repeat of a request gets its
   *  first answer (nothing is done twice) and a key reused for another file is refused — that cache,
   *  and the checks, are what protect; there is no time window (the reviewer's S4: a caller sets its
   *  own clock). → { outcome: deleted · gone · notOurs · unsupported · notAllowed · limited ·
   *  unreachable · refused · off } */
  async function mediaDelete(b) {
    if (!b || typeof b !== "object" || !KEY.test(b.key ?? "") || typeof b.mxc !== "string" || !EVENT.test(b.eventId ?? "")) return { outcome: "refused" }
    if (!(await janitorUp())) return { outcome: "off" }
    const prior = doneGet(`x:${b.key}`)
    if (prior) return prior.mxc === b.mxc && prior.eventId === b.eventId ? { outcome: prior.outcome } : { outcome: "refused" }
    const done = (outcome) => {
      if (["deleted", "gone", "notOurs", "unsupported"].includes(outcome)) { remember(otherMap, "doneOther", DONE_MAX, `x:${b.key}`, { mxc: b.mxc, eventId: b.eventId, outcome }); save() }
      log(`a copied file's removal: ${outcome}`)
      return { outcome }
    }
    const m = /^mxc:\/\/([^/\s]+)\/([A-Za-z0-9_-]{1,255})$/.exec(b.mxc)
    if (!m || m[1] !== server) return done("notOurs")
    const rec = writtenFile(b.eventId)
    if (rec === undefined) return { outcome: "unreachable" }
    if (!rec || rec.mxc !== b.mxc || !ownGhost(rec.mxid)) return done("notOurs")
    const elsewhere = otherEvents(b.mxc, b.eventId)
    if (elsewhere === undefined) return { outcome: "unreachable" }
    if (elsewhere) return done("notOurs")
    const ev = await hs("GET", `/_matrix/client/v3/rooms/${encodeURIComponent(rec.room)}/event/${encodeURIComponent(b.eventId)}`, { as: rec.mxid })
    if (ev.status === null || ev.status >= 500) return { outcome: "unreachable" }
    if (ev.status !== 200 || ev.json?.sender !== rec.mxid || ev.json?.event_id !== b.eventId) return done("notOurs")
    const url = ev.json?.content?.url
    if (url !== undefined && url !== b.mxc) return done("notOurs")
    const o = await janitorAsk({ mxc: b.mxc, uploader: rec.mxid })
    return ["deleted", "gone", "notOurs", "unsupported"].includes(o) ? done(o) : { outcome: o }
  }
  /** Uploads the relay made that it can PROVE never became an event (the reviewer's S3): no send with
   *  them was ever begun (the durable "attempted" mark is written BEFORE every send, and cleared only
   *  when the homeserver refused that send outright), and no event of its record holds them. Removed
   *  through the janitor, which checks the uploader itself. An upload whose send may have happened is
   *  never swept. */
  async function dropUnheld(match) {
    if (!(await janitorUp())) return
    for (const u of st.uploads.filter(match)) {
      if (heldMxc(u.mxc) || attempted(u.mxc) !== false || !ownGhost(u.as)) continue
      const o = await janitorAsk({ mxc: u.mxc, uploader: u.as })
      if (o === "deleted" || o === "gone") u.removed = true
    }
    st.uploads = st.uploads.filter((u) => !u.removed)
    save()
  }

  /** A Discord reaction on the site, as the bridge writes one (d2m/actions/add-reaction.js): an
   *  m.reaction by the reactor's bridge account; a custom emoji's key is its mxc with `shortcode`.
   *  Only for a reaction the relay itself saw on Discord. */
  async function reactOnMatrix(op) {
    // The relay's own saved event list (it survives a restart): the newest add of this emoji by
    // this person on this message.
    const want = reactionKey(op.emoji)
    const seenR = want ? st.reactions.findLast((e) => e.kind === "react" && e.messageId === op.discordMessageId && e.userId === op.userId && reactionKey(e.emoji) === want) ?? null : null
    if (!seenR || !EVENT.test(op.eventId ?? "")) return { ok: false, outcome: "refused", words: WORDS.unknownMessage }
    const mxid = await puppet(seenR.author, op.safeName !== false)
    if (!mxid) return { ok: false, outcome: "unreachable", words: WORDS.noAccount }
    let key = seenR.emoji.unicode ?? null
    let shortcode
    if (!key) {
      const [pic] = await emojiPictures({ emoji: [seenR.emoji] }, [seenR.emoji.id])
      if (!pic) return { ok: false, outcome: "refused", words: WORDS.noEmoji, why: "noEmoji" }
      key = pic.mxc
      shortcode = `:${seenR.emoji.name}:`
    }
    const r = await hs("PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(st.config.roomId)}/send/m.reaction/${txn(op.key)}`,
      // The bridge's `shortcode`, and the site's own spelling of it (web useRoomActions.ts), so a
      // site person's tap on the same emoji joins the same pile.
      { as: mxid, body: { "m.relates_to": { rel_type: "m.annotation", event_id: op.eventId, key }, ...(shortcode ? { shortcode, "com.beeper.reaction.shortcode": shortcode } : {}) } })
    if (r.status === 200 && EVENT.test(r.json?.event_id ?? "")) return { ok: true, eventId: r.json.event_id, as: mxid }
    return r.status === null || r.status >= 500 || r.status === 429 ? { ok: false, outcome: "unreachable", words: WORDS.hsUnreachable } : { ok: false, outcome: "refused", words: WORDS.hsRefused }
  }

  // ── What Discord says: the event list the site reads ───────────────────────────────────────────
  const authorOf = (a) => (a && SNOW.test(a.id ?? "") ? {
    id: a.id, username: str(a.username, 40), globalName: a.global_name ? str(a.global_name, 100) : null, nick: null,
    discriminator: typeof a.discriminator === "string" ? a.discriminator.slice(0, 4) : "0", avatar: typeof a.avatar === "string" ? a.avatar.slice(0, 40) : null, bot: a.bot === true,
  } : null)
  /** Discord's own marks in a message, as words: people, roles, channels, custom emoji. */
  function plain(m) {
    const names = new Map((Array.isArray(m.mentions) ? m.mentions : []).filter((u) => SNOW.test(u?.id ?? "")).map((u) => [u.id, str(u.global_name || u.username, 100)]))
    return String(m.content ?? "").slice(0, 4000)
      .replace(/<@!?(\d{17,20})>/g, (_, id) => `@${names.get(id) || "someone"}`)
      .replace(/<@&\d{17,20}>/g, "@role").replace(/<#\d{17,20}>/g, "#channel")
      .replace(/<a?:([A-Za-z0-9_]{1,32}):\d{17,20}>/g, ":$1:")
  }
  const attachmentsOf = (m) => (Array.isArray(m.attachments) ? Math.min(m.attachments.length, 20) : 0) + (Array.isArray(m.sticker_items) ? Math.min(m.sticker_items.length, 3) : 0)
  /** A message's files as Discord describes them (task 78): ids, names, sizes, declared types and
   *  dimensions — what the site decides to carry from; the relay fetches only these, only from Discord. */
  const filesOf = (m) => (Array.isArray(m.attachments) ? m.attachments : []).filter((a) => a && SNOW.test(a.id ?? "") && typeof a.url === "string").slice(0, 10).map((a) => ({
    id: a.id, filename: str(a.filename, 100), size: Number.isInteger(a.size) ? a.size : 0,
    contentType: typeof a.content_type === "string" ? a.content_type.slice(0, 100) : null,
    width: Number.isInteger(a.width) ? a.width : null, height: Number.isInteger(a.height) ? a.height : null,
    description: typeof a.description === "string" ? a.description.slice(0, 500) : null, url: a.url.slice(0, 2000),
  }))
  /** The custom emoji a message's words name (`<:name:id>`), once each. */
  const emojiOf = (m) => [...new Map([...String(m.content ?? "").matchAll(/<(a?):([A-Za-z0-9_]{1,32}):(\d{17,20})>/g)].map((x) => [x[3], { id: x[3], name: x[2], animated: x[1] === "a" }])).values()].slice(0, 20)
  /** The message a Discord reply answers, in the same post. */
  const replyOf = (m) => (m.type === 19 && SNOW.test(m.message_reference?.message_id ?? "") && (m.message_reference.channel_id ?? m.channel_id) === m.channel_id ? m.message_reference.message_id : null)

  function emit(e) {
    st.seq += 1
    st[listFor(e.kind)].push({ seq: st.seq, at: now(), ...e })
    prune()
    lastEventAt = now()
    saveSoon()
  }
  /** Each list of records within its bound (RECORD_LISTS): posts and comments by their own rule. */
  function prune() {
    for (const l of RECORD_LISTS) {
      if (l.name === "events") pruneMessages()
      else if (st[l.name].length > l.max) st[l.name].splice(0, st[l.name].length - l.max)
    }
  }
  /** Posts and comments stay while a write for them may still come (MESSAGE_KEEP_MS); one that goes
   *  is remembered as expired, so a late write says why. */
  function pruneMessages() {
    const gone = []
    const cutoff = now() - MESSAGE_KEEP_MS
    while (st.events.length > EVENTS_MAX && st.events[0].at < cutoff) gone.push(st.events.shift())
    while (st.events.length > MESSAGES_MAX) gone.push(st.events.shift())
    for (const e of gone) {
      const id = e.kind === "post" ? e.threadId : e.kind === "comment" ? e.messageId : null
      if (id) st.expired.push(id)
    }
    if (st.expired.length > EXPIRED_MAX) st.expired.splice(0, st.expired.length - EXPIRED_MAX)
  }

  /** A message removed on Discord: the relay's copy of its words (and its author's names) goes; ids stay. */
  // ── The files the relay wrote, for their removal (the reviewer's B1) ─────────────────────────────
  // Its OWN durable record, made at the moment it wrote each media event: event id → file address and
  // the bridge account it wrote as. The removal (mediaDelete) acts only on what this record, the
  // event itself and the homeserver's own word all say — never on a later claim by anyone.
  let filesDb = null
  const files = () => {
    if (filesDb) return filesDb
    const { DatabaseSync } = require("node:sqlite")
    filesDb = new DatabaseSync(path.join(o.data, "forum-files.db"))
    filesDb.exec(`CREATE TABLE IF NOT EXISTS written (event_id TEXT PRIMARY KEY, mxc TEXT NOT NULL, mxid TEXT NOT NULL, room TEXT NOT NULL, at INTEGER NOT NULL)`)
    // A send with this file was BEGUN (written before every send: the reviewer's S3) — the sweep never
    // removes such an upload; cleared only when the homeserver refused that send outright.
    filesDb.exec(`CREATE TABLE IF NOT EXISTS attempted (mxc TEXT PRIMARY KEY, at INTEGER NOT NULL)`)
    return filesDb
  }
  /** → true when recorded; false when the record could not be made (the write is then "unreachable"
   *  and tried again — a file must never be live without its record). */
  const wrote = (eventId, mxc, mxid) => {
    try { files().prepare("INSERT OR IGNORE INTO written (event_id, mxc, mxid, room, at) VALUES (?, ?, ?, ?, ?)").run(eventId, mxc, mxid, st.config.roomId, now()); return true } catch (e) { log(`could not record a file it wrote: ${e && e.code ? e.code : "database"}`); return false }
  }
  const markAttempt = (mxc) => { try { files().prepare("INSERT OR IGNORE INTO attempted (mxc, at) VALUES (?, ?)").run(mxc, now()); return true } catch (e) { log(`could not mark a send begun: ${e && e.code ? e.code : "database"}`); return false } }
  const clearAttempt = (mxc) => { try { files().prepare("DELETE FROM attempted WHERE mxc = ?").run(mxc) } catch { /* it stays held: the safe side */ } }
  /** → true / false; undefined when the record cannot be read (the safe side: held). */
  const attempted = (mxc) => { try { return !!files().prepare("SELECT 1 FROM attempted WHERE mxc = ?").get(mxc) } catch { return undefined } }
  /** Is this file in an event of the record OTHER than this one? undefined: unreadable. */
  const otherEvents = (mxc, eventId) => { try { return !!files().prepare("SELECT 1 FROM written WHERE mxc = ? AND event_id <> ?").get(mxc, eventId) } catch { return undefined } }
  const writtenFile = (eventId) => { try { return files().prepare("SELECT event_id, mxc, mxid, room FROM written WHERE event_id = ?").get(eventId) ?? null } catch { return undefined } }
  const heldMxc = (mxc) => { try { return !!files().prepare("SELECT 1 FROM written WHERE mxc = ?").get(mxc) } catch { return true } }

  /** Every record the state file keeps, with its list (RECORD_LISTS). */
  function* records() { for (const l of RECORD_LISTS) for (const e of st[l.name]) yield { list: l, e } }
  /** What Discord deleted leaves nothing of the person behind: each matching record of every list
   *  is scrubbed (words, files' names, the author — their id too) or dropped (a reaction on it). */
  /** The ONE matcher for "this Discord message or post is gone" (the reviewer, round 5): a message's
   *  own records, and when it is a post's first message (whose id IS the post's) the post's record
   *  too; a whole post: everything in it. Used by the single delete, the bulk delete and the post's
   *  delete alike. */
  const goneFrom = ({ message, thread }) => (e) =>
    (message !== undefined && (e.messageId === message || (e.kind === "post" && e.threadId === message)))
    || (thread !== undefined && e.threadId === thread)
  function forget(match) {
    const drop = new Set()
    for (const { list, e } of records()) {
      if (!match(e)) continue
      if (list.onForget === "drop") { drop.add(e); continue }
      if (list.onForget === "files") { e.name = "file"; e.description = null; continue }
      if (typeof e.content === "string") e.content = ""
      if (typeof e.title === "string") e.title = ""
      if (Array.isArray(e.files)) e.files = e.files.map((x) => ({ id: x.id, size: x.size }))
      if (Array.isArray(e.emoji)) e.emoji = []
      if (e.author) e.author = { id: null, username: "", globalName: null, nick: null, discriminator: "0", avatar: null, bot: e.author.bot === true }
      if ("userId" in e) e.userId = null
      e.forgotten = true
    }
    for (const l of RECORD_LISTS) if (l.onForget === "drop") st[l.name] = st[l.name].filter((e) => !drop.has(e))
  }

  const inForum = (threadId) => st.threads[threadId]?.parent === st.config?.channelId
  const afterPairing = (id) => !st.config?.since || snowTime(id) >= st.config.since
  const echo = (m) => (m.webhook_id && m.webhook_id === st.webhook?.id) || (botId && m.author?.id === botId) || sentMap.get(m.id)?.ours === true

  function onMessage(m) {
    if (!m || !SNOW.test(m.id ?? "") || !inForum(m.channel_id)) return
    if (m.type !== 0 && m.type !== 19) return
    st.lastSeen[m.channel_id] = m.id
    if (echo(m) || !afterPairing(m.id)) { saveSoon(); return }
    const author = authorOf(m.author)
    if (!author) return
    author.nick = m.member?.nick ? str(m.member.nick, 100) : null
    const ghost = simLookup(author.id)
    if (ghost !== undefined) author.ghost = ghost
    const t = st.threads[m.channel_id]
    const extra = { files: filesOf(m), emoji: emojiOf(m), ...(replyOf(m) ? { replyTo: replyOf(m) } : {}) }
    if (m.id === m.channel_id) emit({ kind: "post", threadId: m.channel_id, title: t.name, tags: t.tags, author, content: plain(m), attachments: attachmentsOf(m), ...extra })
    else emit({ kind: "comment", threadId: m.channel_id, messageId: m.id, author, content: plain(m), attachments: attachmentsOf(m), ...extra })
  }

  /** A reaction's emoji as the relay keeps it: { unicode } or a custom { id, name, animated }. */
  const emojiOfReaction = (e) => (e && SNOW.test(e.id ?? "") && /^[A-Za-z0-9_]{1,32}$/.test(e.name ?? "") ? { id: e.id, name: e.name, animated: e.animated === true }
    : e && !e.id && media.unicodeReaction(e.name) ? { unicode: e.name } : null)
  const reactionKey = (e) => (e?.unicode ? `u:${e.unicode}` : e?.id ? `c:${e.id}` : "")
  function onReaction(add, d) {
    if (!d || !SNOW.test(d.user_id ?? "") || !SNOW.test(d.message_id ?? "") || !inForum(d.channel_id) || !afterPairing(d.message_id)) return
    // The bot's own reactions are the site's (no echo).
    if (botId && d.user_id === botId) return
    const emoji = emojiOfReaction(d.emoji)
    if (!emoji) return
    if (add) {
      const author = authorOf(d.member?.user)
      if (!author || author.id !== d.user_id || author.bot) return
      author.nick = d.member?.nick ? str(d.member.nick, 100) : null
      const ghost = simLookup(author.id)
      if (ghost !== undefined) author.ghost = ghost
      emit({ kind: "react", threadId: d.channel_id, messageId: d.message_id, userId: d.user_id, emoji, author })
    } else {
      // An add the site has not been given yet, taken back: neither is shown (the pair coalesces).
      const k = `${d.message_id}:${d.user_id}:${reactionKey(emoji)}`
      const i = st.reactions.findLastIndex((e) => e.kind === "react" && e.seq > st.servedTo && `${e.messageId}:${e.userId}:${reactionKey(e.emoji)}` === k)
      if (i >= 0) { st.reactions.splice(i, 1); saveSoon(); return }
      emit({ kind: "unreact", threadId: d.channel_id, messageId: d.message_id, userId: d.user_id, emoji })
    }
  }

  async function catchUp(threads) {
    // After a gap (a restart, a dropped session): what was said meanwhile in the forum's open posts.
    for (const t of threads) {
      if (stopping || !st.config?.on) return
      if (!t || t.parent_id !== st.config.channelId || !SNOW.test(t.id ?? "")) continue
      const was = st.lastSeen[t.id]
      noteThread(t)
      if (!was) {
        if (!afterPairing(t.id) || st.threads[t.id]?.ours) continue
        const s = await discord("GET", `/channels/${t.id}/messages/${t.id}`)
        if (s.status === 200 && s.json) onMessage(s.json)
        if (!st.lastSeen[t.id]) st.lastSeen[t.id] = t.id
      }
      const from = st.lastSeen[t.id]
      if (!t.last_message_id || t.last_message_id === from || BigInt(t.last_message_id) < BigInt(from)) continue
      const r = await discord("GET", `/channels/${t.id}/messages?after=${from}&limit=50`)
      if (r.status === 200 && Array.isArray(r.json)) for (const m of [...r.json].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) onMessage({ ...m, channel_id: t.id })
    }
    saveSoon()
  }

  function onDispatch(type, d) {
    if (!st.config?.on) return
    switch (type) {
      case "READY": botId = SNOW.test(d?.user?.id ?? "") ? d.user.id : null; break
      case "GUILD_CREATE":
        if (Array.isArray(d?.threads)) void catchUp(d.threads.map((t) => ({ ...t, guild_id: d.id })))
        break
      case "THREAD_CREATE":
        if (d?.parent_id === st.config.channelId) { noteThread(d); saveSoon() }
        break
      case "THREAD_UPDATE": {
        if (d?.parent_id !== st.config.channelId) break
        const before = st.threads[d.id]
        const t = noteThread(d)
        if (before && t && !before.ours && afterPairing(d.id) && (before.name !== t.name || before.tags.join() !== t.tags.join())) emit({ kind: "retitle", threadId: d.id, title: t.name, tags: t.tags })
        else saveSoon()
        break
      }
      case "THREAD_DELETE":
        if (d?.parent_id === st.config.channelId && SNOW.test(d.id ?? "") && afterPairing(d.id)) {
          forget(goneFrom({ thread: d.id }))
          // The post is gone: its own record (title, tags, the last message seen) goes with it.
          delete st.threads[d.id]
          delete st.lastSeen[d.id]
          emit({ kind: "thread-delete", threadId: d.id })
        }
        break
      case "MESSAGE_CREATE": onMessage(d); break
      case "MESSAGE_UPDATE":
        if (d && SNOW.test(d.id ?? "") && inForum(d.channel_id) && typeof d.content === "string" && !echo(d) && afterPairing(d.id)) {
          emit({ kind: "edit", threadId: d.channel_id, messageId: d.id, content: plain(d), attachments: attachmentsOf(d) })
        }
        break
      case "MESSAGE_DELETE":
        if (d && SNOW.test(d.id ?? "") && inForum(d.channel_id) && afterPairing(d.id)) {
          forget(goneFrom({ message: d.id }))
          emit({ kind: "delete", threadId: d.channel_id, messageId: d.id })
        }
        break
      case "MESSAGE_REACTION_ADD": case "MESSAGE_REACTION_REMOVE": onReaction(type === "MESSAGE_REACTION_ADD", d); break
      case "MESSAGE_REACTION_REMOVE_ALL": case "MESSAGE_REACTION_REMOVE_EMOJI":
        if (d && SNOW.test(d.message_id ?? "") && inForum(d.channel_id) && afterPairing(d.message_id)) {
          const emoji = type === "MESSAGE_REACTION_REMOVE_EMOJI" ? emojiOfReaction(d.emoji) : null
          if (type === "MESSAGE_REACTION_REMOVE_ALL" || emoji) emit({ kind: "unreact-all", threadId: d.channel_id, messageId: d.message_id, ...(emoji ? { emoji } : {}) })
        }
        break
      case "MESSAGE_DELETE_BULK":
        if (d && inForum(d.channel_id) && Array.isArray(d.ids)) for (const id of d.ids.slice(0, 100)) if (SNOW.test(id) && afterPairing(id)) { forget(goneFrom({ message: id })); emit({ kind: "delete", threadId: d.channel_id, messageId: id }) }
        break
      default: break
    }
  }

  // ── The gateway session ────────────────────────────────────────────────────────────────────────
  function setGw(state, words) { gw = { state, words, since: now() } }

  function connect() {
    if (stopping || !st.config?.on || socket) return
    if (typeof token !== "string" || !token) { setGw("off", "no Discord bot token is set"); return }
    if (!WS) { setGw("off", "this Node has no WebSocket"); return }
    const resuming = !!session
    if (!resuming) {
      const day = now() - DAY_MS
      st.identifies = (st.identifies ?? []).filter((t) => t > day)
      if (st.identifies.length >= IDENTIFY_MAX) {
        const again = st.identifies[0] + DAY_MS - now()
        setGw("paused", `The relay used its ${IDENTIFY_MAX} Discord sign-ons for today (they are shared with the bridge, so it stopped); it tries again in ${Math.ceil(again / 3_600_000)} h.`)
        log(`stopped: ${IDENTIFY_MAX} sign-ons in a day`)
        if (!reconnectTimer) reconnectTimer = timers.set(() => { reconnectTimer = null; connect() }, Math.max(again, 1000))
        return
      }
    }
    setGw("connecting", resuming ? "reconnecting to Discord" : "connecting to Discord")
    let ws
    try { ws = new WS(resuming ? session.url : GATEWAY) } catch { session = null; return later() }
    socket = ws
    let seq = resuming ? session.seq : null
    let acked = true
    const send = (p) => { try { ws.send(JSON.stringify(p)) } catch { /* closing */ } }
    ws.addEventListener("message", (ev) => {
      let p
      try { p = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")) } catch { return }
      if (typeof p?.s === "number") seq = p.s
      switch (p?.op) {
        case 10: {
          const every = Math.max(1000, Number(p.d?.heartbeat_interval) || 41250)
          const tick = () => {
            if (!acked) { try { ws.close(4000) } catch { /* gone */ } return }
            acked = false
            send({ op: 1, d: seq })
            beat = timers.set(tick, every)
          }
          beat = timers.set(tick, Math.floor(every * Math.random()))
          readyTimer = timers.set(() => { readyTimer = null; log("Discord did not say ready in time; reconnecting"); try { ws.close(4000) } catch { /* gone */ } }, READY_MS)
          if (resuming) send({ op: 6, d: { token, session_id: session.id, seq } })
          else {
            st.identifies = [...(st.identifies ?? []), now()]
            save()
            send({ op: 2, d: { token, intents: INTENTS, properties: { os: "linux", browser: "blackbranch", device: "blackbranch" } } })
          }
          break
        }
        case 11: acked = true; break
        case 1: send({ op: 1, d: seq }); break
        // 7: Discord asks for a reconnect (resume). 9: the session is over unless d is true.
        case 7: try { ws.close(4000) } catch { /* gone */ } break
        case 9: if (p.d !== true) session = null; try { ws.close(4000) } catch { /* gone */ } break
        case 0:
          if ((p.t === "READY" || p.t === "RESUMED") && readyTimer) { timers.clear(readyTimer); readyTimer = null }
          if (p.t === "READY") {
            const url = resumeUrl(p.d?.resume_gateway_url)
            session = typeof p.d?.session_id === "string" && url ? { id: p.d.session_id, url, seq } : null
            upSince = now()
            setGw("on", "listening to the forum on Discord")
          }
          if (p.t === "RESUMED") { upSince = now(); setGw("on", "listening to the forum on Discord") }
          if (session && typeof seq === "number") session.seq = seq
          try { onDispatch(p.t, p.d) } catch (e) { log(`an event could not be read: ${e && e.name ? e.name : "error"}`) }
          break
        default: break
      }
    })
    ws.addEventListener("close", (ev) => {
      if (beat) { timers.clear(beat); beat = null }
      if (readyTimer) { timers.clear(readyTimer); readyTimer = null }
      socket = null
      // The wait starts again from 1 s only after a session that really stayed up.
      if (upSince !== null && now() - upSince >= STABLE_MS) backoff = TIMING.backoffMs
      upSince = null
      if (stopping || !st.config?.on) { setGw("off", "off"); return }
      if (FATAL_CLOSE.has(ev?.code) || ev?.code === 4007 || ev?.code === 4009) session = null
      if (FATAL_CLOSE.has(ev?.code)) { setGw("refused", "Discord refused the bot's session (its token or its intents)"); log(`Discord closed the session (${ev.code}); not trying again until the mirror is set again`); return }
      later()
    })
    ws.addEventListener("error", () => { /* a close follows */ })
  }

  /** Discord's resume address (its own gateway hosts only; a loopback stand-in in the tests). */
  function resumeUrl(v) {
    if (typeof v !== "string") return null
    const ok = /^wss:\/\/[a-z0-9-]+\.discord\.gg\/?$/.test(v) || (GATEWAY.startsWith("ws://127.0.0.1:") && /^ws:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(v))
    return ok ? `${v.replace(/\/?$/, "/")}?v=10&encoding=json` : null
  }

  function later() {
    socket = null
    setGw("retrying", "lost Discord; trying again")
    if (reconnectTimer) return
    reconnectTimer = timers.set(() => { reconnectTimer = null; connect() }, backoff)
    backoff = Math.min(backoff * 2, TIMING.backoffMaxMs)
  }

  function disconnect() {
    session = null
    if (reconnectTimer) { timers.clear(reconnectTimer); reconnectTimer = null }
    if (beat) { timers.clear(beat); beat = null }
    const s = socket
    socket = null
    if (s) try { s.close(1000) } catch { /* gone */ }
    setGw("off", "off")
  }

  /** The site's setting for the mirror: which forum, which room, on or off. A new pairing starts
   *  fresh: posts made before it are never sent, and the event numbers go on from where they were. */
  async function configure(c) {
    if (!c || typeof c !== "object") return { ok: false, words: WORDS.shape }
    const on = c.on === true
    const fields = { channelId: c.channelId ?? null, guildId: c.guildId ?? null, roomId: c.roomId ?? null, hubId: c.hubId ?? null }
    if (on && (!SNOW.test(fields.channelId ?? "") || !SNOW.test(fields.guildId ?? "") || !ROOM.test(fields.roomId ?? "") || !(fields.hubId === null || ROOM.test(fields.hubId)))) return { ok: false, words: WORDS.shape }
    if (on) {
      // Only a forum channel of the Discord server the bridge itself is linked to.
      const linked = linkedGuilds()
      if (!linked || !linked.includes(fields.guildId)) return { ok: false, words: WORDS.notLinked }
      const ch = await discord("GET", `/channels/${fields.channelId}`)
      if (ch.status !== 200 || ch.json?.type !== 15 || ch.json?.guild_id !== fields.guildId) return { ok: false, words: WORDS.notForum }
    }
    const was = st.config
    const same = was && was.channelId === fields.channelId && was.roomId === fields.roomId
    st.config = { ...fields, on, since: same && was.on && on ? was.since : on ? now() : was?.since ?? null }
    if (on && !st.forums.includes(fields.channelId)) st.forums = [...st.forums, fields.channelId].slice(-20)
    if (!same) { st.lastSeen = {}; st.joined = {} }
    save()
    disconnect()
    if (on) { backoff = TIMING.backoffMs; connect() }
    return { ok: true, config: st.config }
  }

  return {
    configure,
    events(after, { reactions = false } = {}) {
      const a = Number.isInteger(after) && after >= 0 ? after : 0
      // Posts and comments, and reactions, in one order (two lists: a reaction never evicts a post).
      const page = [...st.events.filter((e) => e.seq > a), ...(reactions ? st.reactions.filter((e) => e.seq > a) : [])].sort((x, y) => x.seq - y.seq).slice(0, PAGE)
      // `last`: the page's highest seq, whatever is served of it — the site moves its cursor there,
      // so no run of events it cannot read is ever a wall (the reviewer's B2). A message Discord
      // deleted (forgotten) is never served: its removal follows; reactions only to a site that asks.
      // An older site (it does not ask for reactions) reads `last` nowhere: every event of its page is
      // served, a forgotten one in its scrubbed form with a placeholder author its door can read (the
      // reviewer's B1 — the relay then refuses any write for it). A newer site skips them by `last`.
      const list = reactions ? page.filter((e) => !e.forgotten) : page.map((e) => (e.forgotten && e.author ? { ...e, author: { ...e.author, id: FORGOTTEN_AUTHOR } } : e))
      const last = page.length ? page.at(-1).seq : a
      // What has been handed to the site: an add up to here is never coalesced away.
      if (reactions && last > st.servedTo) { st.servedTo = last; saveSoon() }
      const oldest = Math.min(st.events[0]?.seq ?? Infinity, st.reactions[0]?.seq ?? Infinity)
      const head = Number.isFinite(oldest) ? oldest : st.seq + 1
      return { head: st.seq, oldest: head, gap: a + 1 < head && st.seq > a, last, events: list }
    },
    mediaDelete,
    discord: discordOp,
    matrix: matrixOp,
    channels,
    status() {
      const c = st.config
      const janitor = janitorNow()
      return { v: 1, config: c ? { channelId: c.channelId, guildId: c.guildId, roomId: c.roomId, hubId: c.hubId, on: c.on, since: c.since } : null,
        gateway: gw, webhook: !!st.webhook, head: st.seq, lastEventAt, bot: botMxid,
        // Task 78: the site sends files, emotes and reactions only to a relay that says it carries them.
        // "mediaDelete": this relay may remove copied files (its token file and an inside address).
        features: ["files", "emoji", "reactions", "replies", ...(janitorKnownUp() ? ["mediaDelete"] : [])], limits: { fileMax: media.FILE_MAX, filesMax: media.FILES_MAX, types: Object.keys(media.KINDS), siteWaitMs: SITE_WAIT_MS },
        emojiTable,
        // The media janitor's own view, and whether its idea of the bridge's accounts is the relay's.
        janitor,
      }
    },
    start() { stopping = false; if (st.config?.on) connect() },
    stop() { stopping = true; disconnect(); if (saveTimer) save() },
  }
}

/** The bounds the site's twin check counts on (web forumMirror/mirror.ts LOST_TWIN_S; pinned by
 *  install/forum-twin-window.test.mjs): the search window around a call, and one call's tries. */
const WINDOW = { lostBeforeMs: LOST_BEFORE_MS, lostAfterMs, callDeadlineMs, callTries: CALL_TRIES, retryWaitMaxMs: RETRY_WAIT_MAX_MS + RETRY_WAIT_PAD_MS }

module.exports = { createForumRelay, simNameFor, downcaseUsername, TIMING, RECORD_LISTS, STATE_KEYS, WINDOW }
