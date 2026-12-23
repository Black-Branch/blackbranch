// Live subtitles (the `captions` module, config/modules.mjs; off on a fresh install).
//
// A transcriber POSTs word events to /captions/events with its own bearer token
// (CAPTIONS_INGEST_TOKEN in this service's .env); every viewer's player gets them on the socket as
// `captions` frames and shows the last two lines over the video, timed to its own picture.
//
// The current words live in memory, per source; a restart starts empty. No word reaches any log
// (the per-minute line counts dropped events and unstored lines, never their text).
//
// FINISHED LINES ARE KEPT WHILE LIVE. Each line cut below (a line ends at a word ending in . ? or !,
// at 40 words, or at its source's `clear`) is written to stream.live_lines (v205) while a stream is
// open, and goes to the install's internal sockets as its own `live_line` frame {src, label, a, b,
// text} (never to a viewer's socket: ws-hub.js sendInternal). The stream's after-stream transcript
// (recording-subtitles.js) deletes its live lines in the transaction that stores it; a stream that
// never gets one keeps them, and they go with the stream. GET /captions/live-lines (internal) gives
// the open stream's last minutes, so a process that restarts mid-stream can catch up.
//
// The event contract (each a JSON object with `seq`, `t` = the sender's wall clock, epoch s, and
// `kind`):
//   sources {list:[{src,label}]} · add {src,id,w,a,b,after} · change {src,id,w,a,b}
//   remove {src,ids} · settle {src,ids} · clear {src} · snapshot {run,sources,words:{src:[{id,w,a,b,s}]}}
//   off · hb (keep-alive, at least every 5 s)
// `a`/`b` are the spoken start and end, epoch s, on the sender's clock. `add` puts the word after
// the word `after` names; no `after`, or one this side does not know, appends it.
// VIEWERS GET SETTLED WORDS ONLY. The transcriber's unsettled tail (its add/change/remove) is applied
// here and never broadcast: a word goes to viewers once it settles, in spoken order, as an `add`
// followed by one `settle` naming the batch (so a page on an older build reads it as settled); a
// block's words still unsettled at its `clear`, `off`, `sources` or the silence go out first, as
// settled. A viewer's page therefore only ever appends a word. A connecting socket's snapshot holds
// the words viewers were sent.
// SOURCES. `src` is a key the sender chooses (lower-case letters, digits, `-`, `_`; 1 to 16
// characters), each shown with the label its `sources` list gives; `mic` is the streamer, shown
// without a label. At most 8 at a time: a source counts from its first event until a `sources` list
// leaves it out, `off`, a `snapshot` without it or the silence; an event for a ninth is dropped and
// counted. Memory is held to that cap times the per-source word limits below.
//
// CLOCK. Each word's a/b is moved onto this server's clock on arrival: offset = now − t of the POST's
// newest event, the smallest offset seen in the last minute (transit only ever adds, so the
// smallest is the truest). Frames carry server-clock ms and `now`, so a browser keeps its own
// offset the same way.
//
// TRANSLATION. The languages are the install's (`captions.spokenLanguage`, the words as spoken, and
// `captions.translateLanguages`, read at each use; captionLanguages() below); every frame names them
// as `langs`, the spoken one first, for the player's menu. A viewer who picks a translated language
// makes their page say so on its
// 30 s status poll; web forwards it here (POST /captions/want). A language is wanted while it was
// asked for in the last 2 minutes. Settled words are cut into lines (a line ends at a word ending
// in . ? or !, at 40 words, or at its source's `clear`); each line goes once to the
// `captions.translate` slot per wanted language, and the answer is broadcast as a `line` event
// {lang, src, a, b, text} (a/b: the first word's start and the last word's end, server ms). Nothing
// wanted, the slot not configured, or either price setting unset: no call. A failed or refused call drops that line silently
// (the AI wrapper's own health path raises its alarm). The cost of the calls since the stream
// started, at the install's prices, is held to `captions.translateCapUsd`: at the cap translation
// stops for the stream and ONE alarm is raised; the original words go on. No translated text is
// stored or logged.
//
// READ ALOUD. While the streamer (`mic`) reads a chat message aloud, the rule in read-aloud.js
// recognises it (setting `captions.readAloud`, on by default; read at each POST). After a POST's
// events are applied, when an add or change touched `mic`, the rule runs at each of his tokens from
// the first one touched, against the chat buffer's lines of the last 90 s (a person's or a bot's line:
// not system, deleted or encrypted). A hit makes the message the highlight as a click would
// (`onRecognised`, chat-mod.js autoSpotlight) and sends a server-made event
//   quote {src, q, from, to}   q = the quote's own id; from/to = ids of the first and last quoted word
// to viewers in the `captions` frame that carries its `to` word to them (the newest per source waits
// until then; a withdrawal goes only for a quote they were sent). While open, each next token of his that is the message's next token
// (or one or two further on) moves `to` and the event goes again with the same q; any other token
// ends it (nothing sent). Its first word removed: {from: null, to: null} withdraws it; its `to`
// removed (a tail rewrite): `to` moves back to the last quoted word still held and goes again. A
// `quote` from the transcriber is dropped like any unknown kind. The POST's answer carries the quote
// events it made as `events` (left out when none), ids as the sender sent them. A connecting socket
// gets each source's quote viewers hold after the snapshot while its first word is held. No timers; nothing kept.

'use strict';
const crypto = require('crypto');
const express = require('express');
const { AI_ADAPTER } = require('./aiAdapter.generated.js');
const readAloud = require('./read-aloud.js');

const SLOT = 'captions.translate';
const { CAPTION_LANGUAGES } = require('./captionLanguages.generated.js');

/** The install's subtitle languages, from the settings layer `config`: { spoken, targets, offered }
 *  (config/caption-languages.mjs resolve). The after-stream text (after-stream-text.js) translates
 *  into the same targets. A settings layer that cannot be read: the defaults. */
function captionLanguages(config) {
  let spoken = null;
  let targets = null;
  try { spoken = config.get('captions.spokenLanguage'); targets = config.get('captions.translateLanguages'); } catch { /* the defaults */ }
  return CAPTION_LANGUAGES.resolve(spoken, targets);
}
/** The name the model is given for a language. */
const englishName = (code) => CAPTION_LANGUAGES.entry(code)?.english ?? code;
const WANT_MS = 120_000;
const LINE_WORDS = 40;
const LINE_END = /[.?!]["'’”)\]]*$/;

const KINDS = new Set(['sources', 'add', 'change', 'remove', 'settle', 'clear', 'snapshot', 'off', 'hb']);
const SOURCE_KEY = /^[a-z0-9_-]{1,16}$/;
const MAX_SOURCES = 8;
const MAX_EVENTS = 200;
const MAX_BODY = '64kb';
const MAX_WORD = 64;
const MAX_ID = 32;
const MAX_LABEL = 40;
/** Settled words kept per source; the unsettled tail is never cut. A hard cap on the whole list too. */
const KEEP_SETTLED = 60;
const KEEP_ALL = 200;
const SILENCE_MS = 10_000;
/** A gap between the transcriber's posts longer than this starts a new run of them (the Doctor's
 *  `captions.heard`); its keep-alives come every few seconds. */
const HEARD_GAP_MS = 60_000;
const OFFSET_WINDOW_MS = 60_000;
const LOG_EVERY_MS = 60_000;
/** The catch-up route's reach: at most this many minutes back, and this many lines. */
const RECENT_MINUTES_MAX = 30;
const RECENT_LINES_MAX = 300;
/** The streamer's source: the only one a read-aloud is recognised on. */
const MIC = 'mic';
/** How far his next token may skip ahead in the message and still carry a quote on. */
const FOLLOW_SKIP = 3;
/** His tokens the rule looks back over (read-aloud.js rule B's span). */
const RULE_TAIL = 7;
/** A chat line the rule may match: a person's or a bot's line, shown, readable, at most 90 s old. */
const AGE_MS = 90_000;
const eligible = (m, at) => m && m.type === 'message' && m.platform !== 'system' && !m.system && !m.deleted
  && !m.encrypted && typeof m.message === 'string' && typeof m.ts === 'number' && m.ts >= at - AGE_MS;

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
// A key is a property name here and in every player: never one an object already has (`constructor`, `__proto__`).
const isSrc = (v) => typeof v === 'string' && SOURCE_KEY.test(v) && !(v in Object.prototype);
const isId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= MAX_ID) || (finite(v) && String(v).length <= MAX_ID);
const isWord = (v) => typeof v === 'string' && v.length <= MAX_WORD;
const isIdList = (v) => Array.isArray(v) && v.length <= MAX_EVENTS && v.every(isId);

/** The cleaned event, or null when it breaks a rule. Times stay on the sender's clock here. */
function clean(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (!KINDS.has(e.kind) || !finite(e.seq) || !finite(e.t)) return null;
  const base = { kind: e.kind, seq: e.seq, t: e.t };
  switch (e.kind) {
    case 'off': case 'hb': return base;
    case 'clear': return isSrc(e.src) ? { ...base, src: e.src } : null;
    case 'remove': case 'settle':
      return isSrc(e.src) && isIdList(e.ids) ? { ...base, src: e.src, ids: e.ids.map(String) } : null;
    case 'add': case 'change': {
      if (!isSrc(e.src) || !isId(e.id) || !isWord(e.w) || !finite(e.a) || !finite(e.b)) return null;
      // `raw`: the id as the sender sent it (a number stays a number in the POST's answer); never broadcast.
      const out = { ...base, src: e.src, id: String(e.id), raw: e.id, w: e.w, a: e.a, b: e.b };
      if (e.kind === 'add' && e.after !== undefined && e.after !== null) {
        if (!isId(e.after)) return null;
        out.after = String(e.after);
      }
      return out;
    }
    case 'sources': {
      const list = cleanSources(e.list);
      return list ? { ...base, list } : null;
    }
    case 'snapshot': {
      const sources = cleanSources(e.sources ?? []);
      if (!sources || !e.words || typeof e.words !== 'object' || Array.isArray(e.words)) return null;
      if (new Set([...sources.map((x) => x.src), ...Object.keys(e.words)]).size > MAX_SOURCES) return null;
      const words = {};
      for (const [src, list] of Object.entries(e.words)) {
        if (!isSrc(src) || !Array.isArray(list) || list.length > KEEP_ALL) return null;
        const ws = [];
        for (const x of list) {
          if (!x || !isId(x.id) || !isWord(x.w) || !finite(x.a) || !finite(x.b)) return null;
          ws.push({ id: String(x.id), raw: x.id, w: x.w, a: x.a, b: x.b, s: !!x.s });
        }
        words[src] = ws;
      }
      return { ...base, sources, words };
    }
    default: return null;
  }
}

function cleanSources(list) {
  if (!Array.isArray(list) || list.length > MAX_SOURCES) return null;
  const out = [];
  for (const x of list) {
    if (!x || !isSrc(x.src) || typeof x.label !== 'string' || x.label.length > MAX_LABEL) return null;
    out.push({ src: x.src, label: x.label });
  }
  return out;
}

/**
 * @param {object} o
 * @param {(frame: object) => void} o.broadcast  ws-hub's broadcast
 * @param {() => number} [o.now]  ms clock (tests)
 * @param {string} [o.token]  the bearer token; defaults to CAPTIONS_INGEST_TOKEN, read at start()
 * @param {number} [o.silenceMs]  [o.logEveryMs]  shorter in tests
 * @param {object} [o.ai]  the AI wrapper (ai.js); [o.config] the settings layer; [o.notify] notify.js
 * @param {() => string|null} [o.prompt]  the install's own translation prompt (content), or null
 * @param {import('pg').Pool} [o.pool]  where finished lines are kept while live; none = not kept
 * @param {(frame: object) => void} [o.sendInternal]  ws-hub's internal-only send, for `live_line`
 * @param {() => object[]} [o.messages]  ws-hub's chat buffer (msgBuffer), read at each POST
 * @param {(platform: string, messageId: string|number) => void} [o.onRecognised]  a message read aloud
 */
function createCaptions({
  broadcast, now = Date.now, log = console, token, silenceMs = SILENCE_MS, logEveryMs = LOG_EVERY_MS,
  ai = null, config = null, notify = (...a) => require('./notify.js').notify(...a), prompt = () => null,
  pool = null, sendInternal = () => {}, messages = () => [], onRecognised = () => {},
} = {}) {
  const aiOf = () => ai || require('./ai').ai;
  const cfg = () => config || require('./instance-config').instanceConfig;
  const languages = () => captionLanguages(cfg());
  /** A `captions` frame. `translated`: whether translation is set up (both prices), so the player
   *  offers the translated languages only then; `langs`: the spoken language, then the translated ones. */
  const frameOf = (events) => ({ type: 'captions', now: now(), translated: !!prices(), langs: languages().offered, events });
  /** src → label, from the last `sources` or `snapshot`. */
  let labels = new Map();
  /** src → [{ id, w, a, b, s }] in spoken order; a/b in server-clock ms. */
  let words = new Map();
  /** [{ at, offset }] of the last minute, ms. */
  let offsets = [];
  let live = false;
  let silenceTimer = null;
  let logTimer = null;
  let dropped = 0;
  let unstored = 0;
  let want = null;
  let running = false;
  /** The transcriber's current run of posts (a POST with the token, ms): its first and its last; a
   *  gap over HEARD_GAP_MS starts a new run. And when this process started listening. The Doctor's
   *  `captions.heard` holds the run against the last stream, and tells a silent stream from a restart. */
  let heardFrom = null;
  let heardAt = null;
  let upSince = null;

  // ── read aloud ──
  /** Word object → its id as the sender sent it (for the POST's answer). */
  let rawOf = new WeakMap();
  /** src → the quote being drawn: { q, from, fromRaw, to, toRaw, toK, msgIdx, toks, pairs, open }.
   *  toK: which token of the `to` word; pairs: every quoted token { id, raw, k, m } (m = message token). */
  const quotes = new Map();
  /** Message key → ms of its last recognition (one per 20 s). */
  const lastHit = new Map();
  let quoteSeq = 0;
  /** The quote events this POST made: q → the event with the ids as stored (strings). */
  let made = new Map();

  // ── what viewers have ──
  /** Word objects broadcast to viewers (each once, settled, in spoken order). */
  let delivered = new WeakSet();
  /** src → the newest quote event not yet broadcast: it goes once its `to` word has. */
  const pendingQuote = new Map();
  /** src → the quote viewers hold now ({ q, from, to }), for a socket that connects. */
  const shownQuote = new Map();

  // ── translation ──
  /** lang → when a viewer last asked for it (ms). */
  const asked = new Map();
  /** src → the settled words of the line being built: [{ w, a, b }]. */
  let building = new Map();
  /** Word objects already cut into a line (the word lists hold the objects themselves). */
  let taken = new WeakSet();
  /** This stream's translation cost so far ($), and whether the cap stopped it. */
  let spentUsd = 0;
  let capped = false;
  /** lang → translated lines sent since the last log line (counts only; never text). */
  const sent = new Map();

  function wanted() {
    const at = now();
    return languages().targets.filter((l) => asked.has(l) && at - asked.get(l) <= WANT_MS);
  }

  /** Move a source's newly settled words, in spoken order, onto its line; end the line where one ends. */
  function cutLines(src) {
    for (const x of words.get(src) || []) {
      if (taken.has(x)) continue;
      if (!x.s) break;
      taken.add(x);
      const line = building.get(src) || [];
      line.push({ w: x.w, a: x.a, b: x.b });
      building.set(src, line);
      if (LINE_END.test(x.w) || line.length >= LINE_WORDS) endLine(src);
    }
  }

  function endLine(src) {
    const line = building.get(src);
    building.delete(src);
    if (!line || !line.length) return;
    const text = line.map((x) => x.w).join(' ').trim();
    if (!text) return;
    const a = line[0].a;
    const b = line[line.length - 1].b;
    keepLine(src, a, b, text);
    translateLine(src, a, b, text);
  }

  /** A finished line: to the internal sockets, and into stream.live_lines when a stream is open. */
  function keepLine(src, a, b, text) {
    const label = labels.get(src) ?? null;
    sendInternal({ type: 'live_line', src, label, a, b, text });
    if (!pool) return;
    pool.query(
      `INSERT INTO stream.live_lines (stream_id, source, label, starts_at, ends_at, text)
       SELECT stream_id, $1, $2, to_timestamp($3::float8 / 1000), to_timestamp($4::float8 / 1000), $5
         FROM stream.sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
      [src, label, a, b, text],
    ).catch(() => { unstored++; });
  }

  /** The open stream's lines of the last `minutes`, oldest first (a/b: server ms). */
  async function recentLines(minutes) {
    if (!pool) return [];
    const r = await pool.query(
      `SELECT source AS src, label, (extract(epoch FROM starts_at) * 1000)::float8 AS a,
              (extract(epoch FROM ends_at) * 1000)::float8 AS b, text
         FROM stream.live_lines
        WHERE stream_id = (SELECT stream_id FROM stream.sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1)
          AND ends_at > now() - $1::float8 * interval '1 minute'
        ORDER BY ends_at DESC, id DESC LIMIT $2`,
      [minutes, RECENT_LINES_MAX]);
    return r.rows.reverse().map((x) => ({ ...x, a: Math.round(x.a), b: Math.round(x.b) }));
  }

  function num(key, fallback) {
    try {
      const v = cfg().get(key);
      return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
    } catch { return fallback; }
  }

  function hitCap() {
    if (capped) return;
    capped = true;
    const cap = num('captions.translateCapUsd', 1);
    log.warn(`[captions] translation reached its cap of $${cap.toFixed(2)} for this stream; stopped until the next stream`);
    notify('captions.translate.cap', 'Subtitle translation stopped',
      `Subtitle translation reached its cap of $${cap.toFixed(2)} for this stream. The original subtitles go on.`);
  }

  /** Both prices, or null: with either unset there is no translation, since the cap could not be
   *  counted at this model's own prices. */
  function prices() {
    const pin = num('captions.translatePriceInPerM', 0);
    const pout = num('captions.translatePriceOutPerM', 0);
    return pin > 0 && pout > 0 ? { pin, pout } : null;
  }

  function translateLine(src, a, b, text) {
    const langs = wanted();
    if (!langs.length || capped || !prices()) return;
    if (spentUsd >= num('captions.translateCapUsd', 1)) { hitCap(); return; }
    const route = aiOf().route(SLOT);
    if (!route.enabled) return;
    const paid = prices();
    const base = prompt() || AI_ADAPTER.PRODUCT_SLOTS.find((s) => s.id === SLOT).defaultPrompt;
    for (const lang of langs) {
      // The target language is added in code, so an edited prompt cannot drop it.
      const req = { system: `${base}\n\nTranslate into ${englishName(lang)}.`, messages: [{ role: 'user', content: text }], temperature: 0 };
      aiOf().chat(route, req).then((out) => {
        const u = (out && out.usage) || {};
        // The prices as they are now; cleared mid-call, the call is still counted at the last ones set.
        const p = prices() || paid;
        spentUsd += ((u.in || 0) * p.pin + (u.out || 0) * p.pout) / 1e6;
        if (spentUsd >= num('captions.translateCapUsd', 1)) hitCap();
        const t = typeof out?.text === 'string' ? out.text.trim() : '';
        if (!t || out.stopReason === 'refusal' || !running) return;
        sent.set(lang, (sent.get(lang) || 0) + 1);
        broadcast(frameOf([{ kind: 'line', lang, src, a, b, text: t.slice(0, 600) }]));
      }, () => { /* dropped for viewers; the wrapper counts it and raises its own alarm */ });
    }
  }

  /** A viewer's page asked for a language (web forwards the status poll's pick). */
  function ask(lang) {
    if (!languages().targets.includes(lang)) return false;
    asked.set(lang, now());
    return true;
  }

  /** The stream started: the cap counts from zero again. */
  function resetSpend() {
    spentUsd = 0;
    capped = false;
  }

  function offsetNow(t) {
    const at = now();
    offsets = offsets.filter((o) => at - o.at <= OFFSET_WINDOW_MS);
    offsets.push({ at, offset: at - t * 1000 });
    return Math.min(...offsets.map((o) => o.offset));
  }

  const toServer = (s, off) => Math.round(s * 1000 + off);

  function listFor(src) {
    let l = words.get(src);
    if (!l) { l = []; words.set(src, l); }
    return l;
  }

  function trim(l) {
    while (l.length > KEEP_ALL) l.shift();
    let settled = l.reduce((n, x) => n + (x.s ? 1 : 0), 0);
    while (settled > KEEP_SETTLED) {
      const i = l.findIndex((x) => x.s);
      l.splice(i, 1);
      settled--;
    }
  }

  function reset() {
    words = new Map();
    labels = new Map();
    building = new Map();
    taken = new WeakSet();
    quotes.clear();
    delivered = new WeakSet();
    pendingQuote.clear();
    shownQuote.clear();
  }

  /** A source gone (clear, sources, off): its quotes go with it. */
  function dropSource(src) {
    quotes.delete(src);
    pendingQuote.delete(src);
    shownQuote.delete(src);
  }

  /**
   * Broadcast a source's words viewers do not have yet, in spoken order, up to its first unsettled
   * word (`all`: every one, as its block ends). Each goes as an `add` and the batch as one `settle`,
   * so a page on an older build, which shades a word until it is told it settled, reads them as
   * settled. A provisional word never reaches a viewer, so a word once shown is never revised there.
   */
  function release(src, out, all = false) {
    const ids = [];
    for (const x of words.get(src) || []) {
      if (delivered.has(x)) continue;
      if (!x.s && !all) break;
      delivered.add(x);
      ids.push(x.id);
      out.push({ kind: 'add', src, id: x.id, w: x.w, a: x.a, b: x.b });
    }
    if (ids.length) out.push({ kind: 'settle', src, ids });
  }

  /** A pending quote goes once its last word has gone to viewers (its first is before it); a
   *  withdrawal goes only for a quote viewers were sent. */
  function releaseQuotes(out, only) {
    for (const [src, x] of pendingQuote) {
      if (only !== undefined && src !== only) continue;
      if (x.from === null) {
        if (shownQuote.get(src)?.q === x.q) { out.push({ kind: 'quote', src, q: x.q, from: null, to: null }); shownQuote.delete(src); }
        pendingQuote.delete(src);
        continue;
      }
      const l = words.get(src) || [];
      const has = (id) => l.some((w) => w.id === id && delivered.has(w));
      if (!has(x.from) || !has(x.to)) continue;
      out.push({ kind: 'quote', src, q: x.q, from: x.from, to: x.to });
      shownQuote.set(src, { q: x.q, from: x.from, to: x.to });
      pendingQuote.delete(src);
    }
  }

  /** A source's block ends: every word it holds goes to viewers first, with its quote. */
  function flush(src, out) {
    release(src, out, true);
    releaseQuotes(out, src);
  }

  // ── read aloud ──

  function enabled() {
    try { return cfg().get('captions.readAloud') !== false; } catch { return true; }
  }

  /** Note a quote event this POST makes (the last one per quote wins: one event per quote per frame). */
  function emit(src, qs) {
    made.delete(qs.q);
    made.set(qs.q, { src, q: qs.q, from: qs.from, to: qs.to, fromRaw: qs.fromRaw, toRaw: qs.toRaw });
  }

  /** A `remove` on a source with a quote: its first word gone withdraws it; its last gone moves it back. */
  function removeQuoted(src, gone) {
    const qs = quotes.get(src);
    if (!qs) return;
    if (gone.has(qs.from)) {
      quotes.delete(src);
      made.delete(qs.q);
      made.set(qs.q, { src, q: qs.q, from: null, to: null, fromRaw: null, toRaw: null });
      return;
    }
    qs.pairs = qs.pairs.filter((p) => !gone.has(p.id));
    if (!gone.has(qs.to)) return;
    // A tail rewrite: the last quoted word still held (the first word is held, so there is one).
    const p = qs.pairs[qs.pairs.length - 1];
    Object.assign(qs, { to: p.id, toRaw: p.raw, toK: p.k, msgIdx: p.m });
    emit(src, qs);
  }

  /** His tokens as the list stands: [{ tok, id, raw, k }] (k: which token of its word). */
  function micTokens() {
    const out = [];
    for (const x of words.get(MIC) || []) {
      readAloud.tokens(x.w).forEach((tok, k) => out.push({ tok, id: x.id, raw: rawOf.get(x) ?? x.id, k }));
    }
    return out;
  }

  /** After a POST touched his words: carry an open quote on, and run the rule from the first token touched. */
  function scanMic(touched) {
    if (!enabled()) { quotes.delete(MIC); return; }
    const T = micTokens();
    let first = T.findIndex((x) => touched.has(x.id));
    if (first < 0) first = T.length;
    let qs = quotes.get(MIC);
    let follow = Infinity;
    if (qs) {
      const toAt = T.findIndex((x) => x.id === qs.to && x.k === qs.toK);
      // The rule never runs again at a word the held quote already covers (a corrected word inside
      // it would otherwise match an older line sharing its opening, the newer one being in cooldown).
      if (toAt >= 0) first = Math.max(first, toAt + 1);
      if (qs.open) { if (toAt < 0) qs.open = false; else follow = toAt + 1; }
    }
    const at = now();
    let msgs = null;
    for (let k = Math.min(first, follow); k < T.length; k++) {
      const t = T[k];
      if (qs && qs.open && k >= follow) {
        const step = qs.toks.slice(qs.msgIdx + 1, qs.msgIdx + 1 + FOLLOW_SKIP).indexOf(t.tok);
        if (step >= 0) {
          qs.msgIdx += step + 1;
          Object.assign(qs, { to: t.id, toRaw: t.raw, toK: t.k });
          qs.pairs.push({ id: t.id, raw: t.raw, k: t.k, m: qs.msgIdx });
          emit(MIC, qs);
          continue;
        }
        qs.open = false;
      }
      if (k < first) continue;
      msgs ??= messages().filter((m) => eligible(m, at)).map((m) => ({
        key: `${m.platform}:${m.id}`, ts: m.ts, toks: readAloud.tokens(m.message), platform: m.platform, id: m.id,
      }));
      if (!msgs.length) continue;
      const w0 = Math.max(0, k - RULE_TAIL + 1);
      const hit = readAloud.recognise({ words: T.slice(w0, k + 1), messages: msgs, now: at, last: lastHit });
      if (!hit) continue;
      lastHit.set(hit.key, at);
      const msg = msgs.find((m) => m.key === hit.key);
      const pairs = hit.pairs.map(([w, m]) => ({ id: T[w0 + w].id, raw: T[w0 + w].raw, k: T[w0 + w].k, m }));
      const f = T[w0 + hit.fromIdx];
      qs = {
        q: `q${(++quoteSeq).toString(36)}`, from: f.id, fromRaw: f.raw, to: t.id, toRaw: t.raw, toK: t.k,
        msgIdx: hit.msgIdx, toks: msg.toks, pairs, open: true,
      };
      quotes.set(MIC, qs);
      follow = k + 1;
      emit(MIC, qs);
      onRecognised(msg.platform, msg.id);
    }
    for (const [key, ms] of lastHit) if (ms <= at - AGE_MS) lastHit.delete(key);
  }

  /** Apply one cleaned event (times on the server clock), pushing what viewers are sent onto `out`.
   *  The words are applied here as they come (the lines below are cut from them), but a viewer is
   *  sent a word only once it settles (release). */
  function apply(e, off, out) {
    switch (e.kind) {
      case 'hb': return;
      case 'off':
        for (const src of words.keys()) flush(src, out);
        reset();
        out.push({ kind: 'off' });
        return;
      case 'clear':
        flush(e.src, out);
        endLine(e.src); words.delete(e.src); dropSource(e.src);
        out.push({ kind: 'clear', src: e.src });
        return;
      case 'sources': {
        labels = new Map(e.list.map((x) => [x.src, x.label]));
        for (const src of [...words.keys()]) {
          if (labels.has(src)) continue;
          flush(src, out);
          words.delete(src); building.delete(src); dropSource(src);
        }
        out.push({ kind: 'sources', list: e.list });
        return;
      }
      case 'snapshot': {
        reset();
        labels = new Map(e.sources.map((x) => [x.src, x.label]));
        const shown = {};
        for (const [src, list] of Object.entries(e.words)) {
          const l = list.map((x) => {
            const w = { id: x.id, w: x.w, a: toServer(x.a, off), b: toServer(x.b, off), s: x.s };
            rawOf.set(w, x.raw);
            return w;
          });
          trim(l);
          // A transcriber's restart: what it had already settled is not a new line.
          for (const x of l) if (x.s) taken.add(x);
          words.set(src, l);
          // Viewers get its settled words now; the rest as they settle.
          const head = [];
          for (const x of l) { if (!x.s) break; delivered.add(x); head.push({ id: x.id, w: x.w, a: x.a, b: x.b, s: true }); }
          shown[src] = head;
        }
        out.push({ kind: 'snapshot', sources: e.sources, words: shown });
        return;
      }
      case 'add': {
        const l = listFor(e.src);
        const w = { id: e.id, w: e.w, a: toServer(e.a, off), b: toServer(e.b, off), s: false };
        rawOf.set(w, e.raw);
        const had = l.findIndex((x) => x.id === e.id);
        // A word viewers already have is never sent again.
        if (had >= 0) { if (delivered.has(l[had])) delivered.add(w); l.splice(had, 1); }
        const i = e.after === undefined ? -1 : l.findIndex((x) => x.id === e.after);
        if (i >= 0) l.splice(i + 1, 0, w); else l.push(w);
        trim(l);
        return;
      }
      case 'change': {
        const l = listFor(e.src);
        const x = l.find((y) => y.id === e.id);
        const a = toServer(e.a, off);
        const b = toServer(e.b, off);
        if (x) { x.w = e.w; x.a = a; x.b = b; rawOf.set(x, e.raw); } else {
          const w = { id: e.id, w: e.w, a, b, s: false };
          rawOf.set(w, e.raw);
          l.push(w);
          trim(l);
        }
        return;
      }
      case 'remove': {
        const gone = new Set(e.ids);
        words.set(e.src, listFor(e.src).filter((x) => !gone.has(x.id)));
        removeQuoted(e.src, gone);
        return;
      }
      case 'settle': {
        const set = new Set(e.ids);
        const l = listFor(e.src);
        for (const x of l) if (set.has(x.id)) x.s = true;
        release(e.src, out);
        trim(l);
        cutLines(e.src);
        return;
      }
      default: return;
    }
  }

  function armSilence() {
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      silenceTimer = null;
      if (!live) return;
      live = false;
      const out = [];
      for (const src of words.keys()) flush(src, out);
      reset();
      broadcast(frameOf([...out, { kind: 'off' }]));
    }, silenceMs);
    silenceTimer.unref?.();
  }

  /** One POST's events: validate, order, apply, broadcast. Returns the counts. */
  function ingest(body) {
    const kept = [];
    let bad = 0;
    for (const raw of body) {
      const e = clean(raw);
      if (e) kept.push(e); else bad++;
    }
    if (kept.length === 0) { dropped += bad; return { applied: 0, dropped: bad }; }
    kept.sort((x, y) => x.seq - y.seq);
    const off = offsetNow(Math.max(...kept.map((e) => e.t)));
    const out = [];
    let applied = 0;
    made = new Map();
    const touched = new Set();
    let last = null;
    for (const e of kept) {
      // A ninth source at once is dropped like any broken event.
      if (e.src !== undefined && !words.has(e.src) && !labels.has(e.src)
        && new Set([...words.keys(), ...labels.keys()]).size >= MAX_SOURCES) { bad++; continue; }
      applied++;
      apply(e, off, out);
      if (e.kind !== 'hb') last = e.kind;
      if ((e.kind === 'add' || e.kind === 'change') && e.src === MIC) touched.add(e.id);
    }
    dropped += bad;
    // Any event (a keep-alive too) restarts the silence clock, unless the batch ends on `off`.
    live = last !== 'off';
    if (live) armSilence();
    else if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = null; }
    if (touched.size && live) scanMic(touched);
    const quoted = [...made.values()];
    // Viewers get each quote once its words have reached them (the newest per source waits).
    for (const x of quoted) pendingQuote.set(x.src, x);
    releaseQuotes(out);
    if (out.length) broadcast(frameOf(out));
    if (!quoted.length) return { applied, dropped: bad };
    return { applied, dropped: bad, events: quoted.map((x) => ({ kind: 'quote', src: x.src, q: x.q, from: x.fromRaw, to: x.toRaw })) };
  }

  /** The words viewers have (settled ones) for a socket that has just connected; null when nothing is showing. */
  function connectFrame() {
    if (!live) return null;
    const out = {};
    for (const [src, l] of words) {
      const had = l.filter((x) => delivered.has(x)).map((x) => ({ id: x.id, w: x.w, a: x.a, b: x.b, s: true }));
      if (had.length) out[src] = had;
    }
    const sources = [...labels].map(([src, label]) => ({ src, label }));
    const held = [...shownQuote].filter(([src, qs]) => (out[src] || []).some((x) => x.id === qs.from))
      .map(([src, qs]) => ({ kind: 'quote', src, q: qs.q, from: qs.from, to: qs.to }));
    return frameOf([{ kind: 'snapshot', sources, words: out }, ...held]);
  }

  function authorized(req) {
    if (!want) return false;
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
    if (!m) return false;
    const a = crypto.createHash('sha256').update(m[1]).digest();
    const b = crypto.createHash('sha256').update(want).digest();
    return crypto.timingSafeEqual(a, b);
  }

  /** The route's own token check: not requireInternal, not an IP rule — the transcriber is outside. */
  function requireCaptionsToken(req, res, next) {
    if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
    next();
  }

  function registerRoutes(app, { wrap, requireSecret, requireInternal }) {
    // The install's own processes: the open stream's last minutes of finished lines (a process that
    // restarts mid-stream catches up from here; after that the live_line frames carry them).
    app.get('/captions/live-lines', requireInternal, wrap(async (req, res) => {
      const m = Number(req.query.minutes);
      const minutes = Number.isFinite(m) && m > 0 ? Math.min(m, RECENT_MINUTES_MAX) : 10;
      res.json({ lines: await recentLines(minutes) });
    }));
    app.post('/captions/events', requireCaptionsToken, wrap(async (req, res) => {
      const body = req.body;
      if (!Array.isArray(body)) return res.status(400).json({ error: 'expected an array of events' });
      if (body.length > MAX_EVENTS) return res.status(413).json({ error: `at most ${MAX_EVENTS} events` });
      const at = now();
      if (heardAt === null || at - heardAt > HEARD_GAP_MS) heardFrom = at;
      heardAt = at;
      res.json({ ok: true, ...ingest(body) });
    }));
    // Web, forwarding the languages its viewers' pages ask for (at most every 30 s per language).
    app.post('/captions/want', requireSecret, wrap(async (req, res) => {
      const langs = Array.isArray(req.body?.langs) ? req.body.langs.slice(0, 8) : [];
      res.json({ ok: true, taken: langs.filter((l) => typeof l === 'string' && ask(l)) });
    }));
    // The Admin Panel's captions card: this stream's translation cost so far.
    // And the after-stream text's spend (after-stream-text.js) on the newest stream that has an
    // transcript in the spoken language, against its cap; null with no such transcript or no database.
    app.get('/captions/translate', requireSecret, wrap(async (_req, res) => {
      let after = null;
      if (pool) {
        const r = await pool.query(
          `SELECT t.after_spent_usd::float8 AS spent FROM stream.transcripts t JOIN stream.sessions s USING (stream_id)
            WHERE t.language = $1 ORDER BY s.started_at DESC LIMIT 1`, [languages().spoken]);
        if (r.rows[0]) after = { spentUsd: Math.round(Number(r.rows[0].spent) * 10000) / 10000, capUsd: num('captions.afterCapUsd', 2) };
      }
      res.json({
        spentUsd: Math.round(spentUsd * 10000) / 10000, capUsd: num('captions.translateCapUsd', 1), capped, priced: !!prices(), after,
        // The Doctor's `captions.heard`: the token is set, and the transcriber's current run of posts.
        token: !!want, heardFrom, heardAt, upSince,
      });
    }));
  }

  function start() {
    if (running) return;
    running = true;
    want = token ?? (process.env.CAPTIONS_INGEST_TOKEN || null);
    upSince = now();
    if (!want) log.warn('[captions] CAPTIONS_INGEST_TOKEN is not set: every POST /captions/events is refused');
    logTimer = setInterval(() => {
      if (dropped > 0) log.log(`[captions] dropped ${dropped} invalid event(s) in the last minute`);
      if (unstored > 0) log.warn(`[captions] ${unstored} live line(s) could not be stored in the last minute`);
      if (sent.size) log.log(`[captions] translated ${[...sent].map(([l, n]) => `${l}=${n}`).join(' ')} line(s) sent in the last minute`);
      dropped = 0;
      unstored = 0;
      sent.clear();
    }, logEveryMs);
    logTimer.unref?.();
  }

  function stop() {
    running = false;
    if (silenceTimer) clearTimeout(silenceTimer);
    if (logTimer) clearInterval(logTimer);
    silenceTimer = null;
    logTimer = null;
  }

  // requireCaptionsToken: the after-stream subtitles' route (recording-subtitles.js) takes the same token.
  return { start, stop, registerRoutes, connectFrame, resetSpend, requireCaptionsToken };
}

/** The route's own body parser, mounted before the app's (index.js): at most 64 KB, a parse error
 *  answered here rather than as the app's 500. */
const captionsBodyLimit = [
  express.json({ limit: MAX_BODY }),
  // Four arguments: that is how Express tells an error handler.
  (err, _req, res, _next) => res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'too large' : 'bad json' }),
];

// captionLanguages: the after-stream text (after-stream-text.js) and its tracks (recording-subtitles.js)
// use the same languages.
module.exports = { createCaptions, captionsBodyLimit, captionLanguages };
