// The after-stream text (with the `captions` module): once a stream's transcript in the spoken language is stored
// (recording-subtitles.js), a READING TEXT is made beside what was heard, and then translations.
//
// READING. The transcript is edited passage by passage (config/passage.mjs: one speaker's lines that
// follow each other) through the `captions.reading` slot, passages grouped about GROUP_WORDS spoken
// words to a call (a passage never split), sent as a numbered JSON array; the answer is a JSON array
// [{ i, text }]. The model may only remove words and change punctuation and capitals, and that is
// checked here (checkEdit), not trusted: the edit's words (letters and digits, lower case,
// apostrophes dropped) must be the passage's words in order with some left out, at most
// MAX_REMOVED_SHARE of them. A passage refused or missing is sent once more alone, then keeps what was
// heard. Each kept word still belongs to the line it was said in (mapBack): a line's reading_text is
// its kept words (the punctuation on them), reading_starts their starts (v210); '' = no word kept.
// `text` and `word_starts` are never changed: the words removed are the difference. Each call's
// results are written as they come, so a pass stopped in the middle resumes with the passages whose
// lines are still NULL.
//
// THE SPOKEN LANGUAGE (`captions.spokenLanguage`, read when a pass starts) is the source: its
// transcript is the one passed. The reading pass is English's alone (its rule is about English
// fillers): a transcript in any other language has no reading pass, is uploaded as heard, and is
// translated from what was heard when the translation prices are set (no reading price needed).
//
// TRANSLATION. Then the reading text is translated into the install's translation languages
// (captions.js captionLanguages, the spoken one never among them) through the
// `captions.translate` slot (the live one's connection and model), sentence by sentence: a sentence
// ends at . ? or ! (or its passage's end) and is timed from its own first word's start to its last
// word's end. Numbered JSON in, the same count out, else one retry, else those sentences are left out.
// Each translation is cut into lines of at most MAX_LINE characters, the sentence's time shared by
// characters, and each language is stored (the same store() as a posted transcript) when finished.
//
// MONEY AND LOAD. One cap per transcript for both, `captions.afterCapUsd` (default 2), counted from
// each call's tokens at the install's prices (`captions.readingPrice*` for reading, unset = no pass;
// `captions.translatePrice*` for translations, unset = none), added to stream.transcripts
// .after_spent_usd as it goes. At the cap the pass stops where it is: what is done is kept, one
// journal line and one alarm (notify.js, as the live cap's). At most IN_FLIGHT model calls at once, so a live stream's own calls are not starved.
// The state is stream.transcripts.after_state of the spoken language's row: 'reading' → 'translating' →
// 'done'. One journal line a minute while it runs (counts and spend, never text).
'use strict';

const { AI_ADAPTER } = require('./aiAdapter.generated.js');
const { PASSAGE } = require('./passage.generated.js');
const { captionLanguages } = require('./captions.js');
const { CAPTION_LANGUAGES } = require('./captionLanguages.generated.js');

/** The one language the reading pass edits (its rule and prompt are about English speech). */
const READS = 'en';
const READING_SLOT = 'captions.reading';
const TRANSLATE_SLOT = 'captions.translate';
/** The most of a passage's words an edit may leave out (the lead tunes it from a real measurement). */
const MAX_REMOVED_SHARE = 0.35;
/** About this many spoken words per reading call, and per translation call. */
const GROUP_WORDS = 1500;
const TRANSLATE_GROUP_WORDS = 1000;
const IN_FLIGHT = 2;
/** Model calls that fail in a row (not answered at all) before a phase stops, keeping what it has. */
const FAILS_IN_ROW = 3;
/** call()'s answer when the call itself failed, as against an answer that came back. */
const FAILED = Symbol('failed');
/** A line of a translated transcript: at most this many characters (a posted line's own limit). */
const MAX_LINE = 84;
/** A call's own limits: a group's answer is long. */
const CALL_TIMEOUT_MS = 180_000;
const CALL_MAX_TOKENS = 8000;
/** A reading call thinks first (measured 2026-12-15: without it the model dropped meaning and added
 *  almost no quotation marks or dashes), so its answer has room for the thinking too. */
const READING_THINK = 'low';
const READING_MAX_TOKENS = 16000;
const LOG_EVERY_MS = 60_000;
const SENTENCE_END = /[.?!]["'’”)\]]*$/;

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────

const APOSTROPHES = /['’ʼ‘`]/g;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** A text's words as checked: letters and digits, lower case, apostrophes dropped. */
function normWords(s) {
  return String(s ?? '').toLowerCase().replace(APOSTROPHES, '').match(WORD) || [];
}
/** Words that negate (as normWords gives them: "don't" is "dont"), and the contractions with n't. */
const NEGATIONS = new Set(['not', 'no', 'never', 'nothing', 'nobody', 'none', 'nor', 'neither', 'cannot']);
const NT = /^(do|does|did|is|are|was|were|ca|could|wo|would|should|has|have|had|ai|must|need|might|sha|dare)nt$/;
const isNegation = (w) => NEGATIONS.has(w) || NT.test(w);
/** How near (spoken words) a negation left out must be said again and kept. */
const NEGATION_REACH = 8;
/** A "like" before one of these is "about" or "similar to" as often as a filler ("like 30 seconds",
 *  "like a cartoon villain"), and leaving it out makes the claim more exact than it was said. */
const LIKE_KEEP_BEFORE = /^(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half|once|twice|several|few|couple|dozen)$/;
const pieces = (s) => String(s ?? '').split(/\s+/).filter(Boolean);
/** Between two words as heard: a comma or a dash sets a word off; . ? ! or … ends a sentence. */
const SET_OFF = /,|—|–|--|\s-\s|\s-$|^-\s/;
const SENTENCE_EDGE = /[.?!…]/;
/** The longest cut that need not be a repeat of what follows (measured 2026-12-15: a 36-word clause
 *  was cut as a false start). */
const LONG_CUT = 6;
/**
 * The spoken words as normWords gives them, each with what stands between it and its neighbours:
 * `pre` the text before it (from the previous word), `post` the text after it (to the next).
 */
function wordsWithGaps(s) {
  const t = String(s ?? '').toLowerCase().replace(APOSTROPHES, '');
  const m = [...t.matchAll(WORD)];
  return m.map((x, i) => ({
    w: x[0],
    pre: i === 0 ? null : t.slice(m[i - 1].index + m[i - 1][0].length, x.index),
    post: i === m.length - 1 ? null : t.slice(x.index + x[0].length, m[i + 1].index),
  }));
}
/**
 * Why a left-out word is not a filler that may go, or null. "um" and "uh" always may; "hmm" never
 * (it is as often the word talked about); "like" only inside a sentence, set off by a comma or dash
 * on both sides (a sarcastic "Like I care" at a sentence's start turns around without it); "you know"
 * and "I mean" only where a comma, a dash or the sentence's edge sets them off.
 */
function fillerRefusal(g, kept, i) {
  const w = g[i].w;
  if (/^h+m+$/.test(w)) return 'filler';
  // Part of a hyphenated word ("uh-oh", "uh-huh", "far-right") is never a filler of its own.
  if (g[i].pre === '-' || g[i].post === '-') return 'filler';
  const setOffBefore = (k) => g[k].pre === null || SET_OFF.test(g[k].pre) || SENTENCE_EDGE.test(g[k].pre);
  const setOffAfter = (k) => g[k].post === null || SET_OFF.test(g[k].post) || SENTENCE_EDGE.test(g[k].post);
  if (w === 'like') {
    const inside = g[i].pre !== null && SET_OFF.test(g[i].pre) && !SENTENCE_EDGE.test(g[i].pre);
    return inside && g[i].post !== null && SET_OFF.test(g[i].post) ? null : 'filler';
  }
  const pair = (a, b) => w === a && i + 1 < g.length && g[i + 1].w === b && !kept[i + 1];
  if ((pair('you', 'know') || pair('i', 'mean')) && !(setOffBefore(i) && setOffAfter(i + 1))) return 'filler';
  return null;
}

/**
 * Whether `edited` is `spoken` with words only left out (punctuation and capitals free): its words
 * are a subsequence of the spoken ones, and at most `maxShare` of those are gone.
 * A negation (not, no, never, …, a word with n't) may be left out only when the same word is said
 * again within NEGATION_REACH spoken words of it and kept there.
 * A "like" may not be left out before a kept number or "a"/"an" (LIKE_KEEP_BEFORE); "like", "you
 * know", "I mean" and "hmm" only as fillerRefusal allows; a cut over LONG_CUT words only as a repeat.
 * @returns {{ ok: true, removed: number, of: number } | { ok: false, why: 'missing'|'changed'|'negation'|'like'|'filler'|'long_cut'|'too_much' }}
 */
function checkEdit(spoken, edited, maxShare = MAX_REMOVED_SHARE) {
  if (typeof edited !== 'string') return { ok: false, why: 'missing' };
  const s = normWords(spoken);
  const e = normWords(edited);
  const kept = new Array(s.length).fill(false);
  let j = 0;
  for (const w of e) {
    while (j < s.length && s[j] !== w) j++;
    if (j === s.length) return { ok: false, why: 'changed' };
    kept[j] = true;
    j++;
  }
  // A negation left out turns the sentence around, unless it is said again close by (a stutter, a
  // restart) and that one is kept, with every word between the two left out too: a kept word between
  // means another clause ("it's not good, it's not bad" → "It's good, it's not bad." is refused).
  // Either side: the match above keeps the FIRST of two equal words, so "I don't, I don't think" →
  // "I don't think" keeps the first "don't" and leaves out the second.
  const twin = (i, step) => {
    for (let k = i + step; k >= 0 && k < s.length && Math.abs(k - i) <= NEGATION_REACH; k += step) {
      if (kept[k]) return s[k] === s[i];
    }
    return false;
  };
  for (let i = 0; i < s.length; i++) {
    if (kept[i] || !isNegation(s[i])) continue;
    if (!twin(i, -1) && !twin(i, 1)) return { ok: false, why: 'negation' };
  }
  for (let i = 0; i + 1 < s.length; i++) {
    if (s[i] === 'like' && !kept[i] && kept[i + 1] && LIKE_KEEP_BEFORE.test(s[i + 1])) return { ok: false, why: 'like' };
  }
  const removed = s.length - e.length;
  if (s.length && removed / s.length > maxShare) return { ok: false, why: 'too_much' };
  const g = wordsWithGaps(spoken);
  for (let i = 0; i < s.length; i++) if (!kept[i] && fillerRefusal(g, kept, i)) return { ok: false, why: 'filler' };
  // A cut longer than LONG_CUT words is only a repeat: the same words said again beside it and kept
  // (before it as well as after, because the match above keeps the first of two equal words).
  const keptWords = (from, to) => s.slice(from, to).filter((_w, n) => kept[from + n]);
  for (let i = 0; i < s.length;) {
    if (kept[i]) { i++; continue; }
    let k = i;
    while (k < s.length && !kept[k]) k++;
    if (k - i > LONG_CUT) {
      const cut = ` ${s.slice(i, k).join(' ')} `;
      const after = ` ${keptWords(k, s.length).slice(0, k - i + 4).join(' ')} `;
      const before = ` ${keptWords(0, i).slice(-(k - i + 4)).join(' ')} `;
      if (!after.includes(cut) && !before.includes(cut)) return { ok: false, why: 'long_cut' };
    }
    i = k;
  }
  return { ok: true, removed, of: s.length };
}

/**
 * A checked edit of a passage, back on its lines: each kept edited word takes the next equal spoken
 * word, so it belongs to that word's line and has that word's start. A piece with no word in it (a
 * lone dash or quotation mark) goes with the piece before it (the first: with the one after).
 * @param {{ text: string, w: number[]|null }[]} lines  the passage's lines as spoken
 * @param {string} edited  an edit checkEdit accepted
 * @returns {{ text: string, starts: number[]|null }[]}  per line; '' = no word kept; starts null
 *   when the line has no word starts
 */
function mapBack(lines, edited) {
  const spoken = [];
  lines.forEach((l, li) => pieces(l.text).forEach((p, pi) => { for (const w of normWords(p)) spoken.push({ w, li, pi }); }));
  const out = lines.map(() => ({ pieces: [], starts: [] }));
  const put = (at, piece) => {
    out[at.li].pieces.push(piece);
    out[at.li].starts.push(Array.isArray(lines[at.li].w) ? lines[at.li].w[at.pi] : null);
  };
  let j = 0;
  let last = null;
  const lead = [];
  for (const piece of pieces(edited)) {
    const ws = normWords(piece);
    if (!ws.length) { if (last) put(last, piece); else lead.push(piece); continue; }
    let first = null;
    for (const w of ws) {
      while (j < spoken.length && spoken[j].w !== w) j++;
      if (j === spoken.length) throw new Error('mapBack: the edit is not the passage with words left out');
      if (!first) first = spoken[j];
      j++;
    }
    for (const p of lead.splice(0)) put(first, p);
    put(first, piece);
    last = first;
  }
  return out.map((o, li) => ({ text: o.pieces.join(' '), starts: Array.isArray(lines[li].w) ? o.starts : null }));
}

/**
 * A passage's sentences, from the lines as they are read: { a, b } epoch s, a sentence from its
 * first word's start to its last word's end (the next word's start in its line, else the line's
 * end). A word's start is its kept start, else the line's time shared evenly. A sentence ends at a
 * word ending in . ? or !, or at the passage's end.
 * @param {{ a: number, b: number, text: string, starts: number[]|null }[]} lines  epoch s; starts ms after a
 * @returns {{ a: number, b: number, text: string }[]}
 */
function sentencesOf(lines) {
  const out = [];
  let cur = null;
  for (const l of lines) {
    const ps = pieces(l.text);
    const n = ps.length;
    const kept = Array.isArray(l.starts) && l.starts.length === n;
    const startOf = (i) => l.a + (kept ? l.starts[i] / 1000 : (i * (l.b - l.a)) / n);
    ps.forEach((p, i) => {
      const a = startOf(i);
      const b = i + 1 < n ? startOf(i + 1) : l.b;
      if (!cur) cur = { a, b, words: [] };
      cur.words.push(p);
      cur.b = b;
      if (SENTENCE_END.test(p)) { out.push(cur); cur = null; }
    });
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ a: s.a, b: Math.max(s.a, s.b), text: s.words.join(' ') }));
}

/**
 * A translated sentence as transcript lines of at most `max` characters, cut at spaces (a longer word
 * cut where it must), the sentence's time shared by characters.
 * @returns {{ a: number, b: number, text: string }[]}
 */
function cutLines(text, a, b, max = MAX_LINE) {
  const rows = [];
  let row = '';
  for (let word of pieces(text)) {
    while ([...word].length > max) {
      if (row) { rows.push(row); row = ''; }
      rows.push([...word].slice(0, max).join(''));
      word = [...word].slice(max).join('');
    }
    if (!word) continue;
    if (!row) row = word;
    else if ([...row].length + 1 + [...word].length <= max) row += ` ${word}`;
    else { rows.push(row); row = word; }
  }
  if (row) rows.push(row);
  const total = rows.reduce((n, r) => n + [...r].length, 0);
  let done = 0;
  return rows.map((r) => {
    const from = a + ((b - a) * done) / total;
    done += [...r].length;
    return { a: from, b: a + ((b - a) * done) / total, text: r };
  });
}

/** Consecutive groups of `items` of about `max` by `sizeOf` (an item bigger than that alone). */
function groupBy(items, sizeOf, max) {
  const out = [];
  let g = [];
  let n = 0;
  for (const it of items) {
    const s = sizeOf(it);
    if (g.length && n + s > max) { out.push(g); g = []; n = 0; }
    g.push(it);
    n += s;
  }
  if (g.length) out.push(g);
  return out;
}

/** A model's answer as i → text: a JSON array of { i, text } (a code fence or words around it
 *  ignored); null when there is none. */
function parseNumbered(answer) {
  const s = typeof answer === 'string' ? answer : '';
  const from = s.indexOf('[');
  const to = s.lastIndexOf(']');
  if (from < 0 || to < from) return null;
  let arr;
  try { arr = JSON.parse(s.slice(from, to + 1)); } catch { return null; }
  if (!Array.isArray(arr)) return null;
  const m = new Map();
  for (const x of arr) if (x && Number.isInteger(x.i) && typeof x.text === 'string') m.set(x.i, x.text);
  return m;
}

/** Run `fn` over `items`, at most `n` at once. */
async function limited(items, n, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

const READING_FORMAT = [
  'The input is a JSON array of passages, each {"i": its number, "text": the passage as heard}.',
  'Answer with ONLY a JSON array holding one object per passage, in the same order: {"i": the same number, "text": the edited passage}. No other text.',
].join('\n');
const translateFormat = (lang) => [
  `Translate into ${CAPTION_LANGUAGES.entry(lang)?.english ?? lang}.`,
  'The input is a JSON array of sentences from one stream, in order, each {"i": its number, "text": the sentence}. Read them as one text, so each is translated in context.',
  'Answer with ONLY a JSON array holding exactly one object per input sentence, in the same order: {"i": the same number, "text": its translation}. No other text.',
].join('\n');
const defaultPrompt = (slot) => AI_ADAPTER.PRODUCT_SLOTS.find((s) => s.id === slot).defaultPrompt;
const literal = (a) => (Array.isArray(a) ? `{${a.join(',')}}` : null);

// ── the pass ─────────────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {(body: { streamId: string, language: string, cues: object[] }) => Promise<boolean>} o.store
 *   recording-subtitles.js store(): a translation is kept as a transcript in its language
 * @param {(streamId: string, language: string, opts: { youtube: boolean }) => Promise<unknown>} o.deliver
 *   the language's tracks written from what is kept (YouTube only for the spoken language)
 * @param {object} [o.ai]  ai.js; [o.config] the settings layer
 * @param {() => string|null} [o.readingPrompt]  [o.translatePrompt]  the install's own prompts, or null
 */
function createAfterStreamText({
  pool, store, deliver, ai = null, config = null, log = console,
  notify = (...a) => require('./notify.js').notify(...a),
  readingPrompt = () => null, translatePrompt = () => null, logEveryMs = LOG_EVERY_MS,
} = {}) {
  const aiOf = () => ai || require('./ai').ai;
  const cfg = () => config || require('./instance-config').instanceConfig;
  /** streamId → the job running in this process. */
  const jobs = new Map();
  /** Model calls in flight across every job, at most IN_FLIGHT; the rest wait their turn. */
  let inFlight = 0;
  const waiting = [];
  const gate = () => (inFlight < IN_FLIGHT ? (inFlight += 1, Promise.resolve()) : new Promise((r) => waiting.push(r)));
  const ungate = () => { const next = waiting.shift(); if (next) next(); else inFlight -= 1; };

  function num(key, fallback) {
    try {
      const v = cfg().get(key);
      return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
    } catch { return fallback; }
  }
  const prices = (which) => {
    const pin = num(`captions.${which}PriceInPerM`, 0);
    const pout = num(`captions.${which}PriceOutPerM`, 0);
    return pin > 0 && pout > 0 ? { pin, pout } : null;
  };
  const cap = () => num('captions.afterCapUsd', 2);
  const routeOf = (slot) => { try { return aiOf().route(slot); } catch { return { enabled: false }; } };
  const canRead = () => routeOf(READING_SLOT).enabled && !!prices('reading') && cap() > 0;
  const canTranslate = () => routeOf(TRANSLATE_SLOT).enabled && !!prices('translate');

  /** The install's languages now: { spoken, targets }. */
  const languages = () => captionLanguages(cfg());
  /** The languages a job's transcript is translated into (never its own). */
  const targetsOf = (job) => languages().targets.filter((l) => l !== job.source);

  /** Whether a new transcript in the spoken language gets the pass. English: the reading slot has a
   *  model, its prices are set, the cap is above zero. Any other: no reading pass, so the same of the
   *  translation slot, with at least one language to translate into. */
  function canRun() {
    try {
      const { spoken, targets } = languages();
      return spoken === READS ? canRead() : canTranslate() && cap() > 0 && targets.length > 0;
    } catch { return false; }
  }

  /** The source transcript's row: its state, spend, and when it was posted (as text: to the µs). */
  async function sourceRow(job) {
    return (await pool.query(
      `SELECT after_state, after_spent_usd, posted_at::text AS posted FROM stream.transcripts WHERE stream_id = $1 AND language = $2`,
      [job.streamId, job.source])).rows[0] || null;
  }

  /** One model call of the pass: its cost added; null when it failed. Stops the job at the cap. */
  async function call(job, slot, which, system, payload) {
    if (job.cancelled || job.capped || job.failed) return null;
    if (job.spent >= cap()) { hitCap(job); return null; }
    const route = routeOf(slot);
    const p = prices(which);
    if (!route.enabled || !p) { job.stopped = true; return null; }
    let out;
    await gate();
    try {
      out = await aiOf().chat({ ...route, timeoutMs: CALL_TIMEOUT_MS, retries: 1 },
        { system, messages: [{ role: 'user', content: JSON.stringify(payload) }], temperature: 0,
          ...(slot === READING_SLOT ? { think: READING_THINK, maxTokens: READING_MAX_TOKENS } : { maxTokens: CALL_MAX_TOKENS }) });
    } catch {
      // The call failed (timeout, an error answer, no key): the wrapper counts it and raises its own
      // alarm. Not a refused edit: nothing is sent again alone, and FAILS_IN_ROW of them stop the phase.
      job.failsInRow += 1;
      if (job.failsInRow >= FAILS_IN_ROW && !job.failed) {
        job.failed = true;
        log.warn(`[after-text] stream ${job.streamId}: ${FAILS_IN_ROW} model calls failed in a row (${slot}); stopped, the rest kept as it is`);
      }
      return FAILED;
    } finally {
      ungate();
    }
    job.failsInRow = 0;
    const u = (out && out.usage) || {};
    await addSpend(job, ((u.in || 0) * p.pin + (u.out || 0) * p.pout) / 1e6);
    job.tokensIn += u.in || 0;
    job.tokensOut += u.out || 0;
    if (out.stopReason === 'refusal') return null;
    return parseNumbered(out.text);
  }

  async function addSpend(job, usd) {
    const r = await pool.query(
      `UPDATE stream.transcripts SET after_spent_usd = after_spent_usd + $3
        WHERE stream_id = $1 AND language = $4 AND posted_at::text = $2 RETURNING after_spent_usd`,
      [job.streamId, job.posted, usd, job.source]);
    if (!r.rowCount) { job.cancelled = true; return; }
    job.spent = Number(r.rows[0].after_spent_usd);
    if (job.spent >= cap()) hitCap(job);
  }

  /** `alarm` false: a resumed pass that starts at the cap (the run that reached it already alarmed). */
  function hitCap(job, alarm = true) {
    if (job.capped) return;
    job.capped = true;
    log.warn(`[after-text] stream ${job.streamId} reached the after-stream cap of $${cap().toFixed(2)} ($${job.spent.toFixed(4)} spent); stopped, what is done is kept`);
    if (alarm) {
      notify('captions.after.cap', 'After-stream text stopped',
        `A stream's after-stream text reached its cap of $${cap().toFixed(2)}. What is done is kept.`);
    }
  }

  /** The state moved on, if the transcript is still the one this job started on. */
  async function setState(job, state) {
    const r = await pool.query(
      `UPDATE stream.transcripts SET after_state = $3 WHERE stream_id = $1 AND language = $4 AND posted_at::text = $2`,
      [job.streamId, job.posted, state, job.source]);
    if (!r.rowCount) job.cancelled = true;
    return !job.cancelled;
  }

  /** The source transcript's lines as spoken, with what is read so far. */
  async function sourceLines(job) {
    return (await pool.query(
      `SELECT id, extract(epoch FROM starts_at)::float8 AS a, extract(epoch FROM ends_at)::float8 AS b, speaker, text,
              word_starts AS w, reading_text, reading_starts
         FROM stream.transcript_lines WHERE stream_id = $1 AND language = $2 ORDER BY starts_at, id`, [job.streamId, job.source])).rows;
  }
  const passagesOf = (lines) => PASSAGE.passagesOf(lines, (l) => (l.speaker === null ? '' : `v:${l.speaker}`));

  /** Each passage's lines' reading text (null edit = as heard), in one write. */
  async function writePassages(job, done) {
    if (job.cancelled || !done.length) return;
    const ids = [];
    const texts = [];
    const starts = [];
    for (const { p, edited } of done) {
      const out = edited === null ? p.lines.map((l) => ({ text: l.text, starts: l.w })) : mapBack(p.lines, edited);
      p.lines.forEach((l, k) => { ids.push(l.id); texts.push(out[k].text); starts.push(out[k].text ? literal(out[k].starts) : null); });
    }
    await pool.query(
      `UPDATE stream.transcript_lines l SET reading_text = x.t, reading_starts = x.s::integer[]
         FROM unnest($1::bigint[], $2::text[], $3::text[]) AS x(id, t, s) WHERE l.id = x.id`, [ids, texts, starts]);
    job.passagesDone += done.length;
  }

  async function readingPass(job) {
    const passages = passagesOf(await sourceLines(job));
    job.passages = passages.length;
    const todo = passages.map((p, i) => ({ i, lines: p.lines, text: p.lines.map((l) => l.text).join(' ') }))
      .filter((p) => p.lines.some((l) => l.reading_text === null));
    job.passagesDone = passages.length - todo.length;
    const system = `${readingPrompt() || defaultPrompt(READING_SLOT)}\n\n${READING_FORMAT}`;
    /** The group sent once: the passages accepted are written; those refused or missing returned. */
    const once = async (group) => {
      const m = await call(job, READING_SLOT, 'reading', system, group.map((p) => ({ i: p.i, text: p.text })));
      // Not sent (cap, no model, a new post) or the call failed: the passages keep what was heard.
      if (m === FAILED) return [];
      if (!m) return job.capped || job.stopped || job.cancelled || job.failed ? [] : group;
      const ok = [];
      const left = [];
      for (const p of group) {
        const c = checkEdit(p.text, m.get(p.i));
        if (c.ok) { ok.push({ p, edited: m.get(p.i) }); job.removed += c.removed; job.words += c.of; } else left.push(p);
      }
      await writePassages(job, ok);
      return left;
    };
    const retry = [];
    await limited(groupBy(todo, (p) => pieces(p.text).length, GROUP_WORDS), IN_FLIGHT, async (g) => { retry.push(...await once(g)); });
    job.retried = retry.length;
    await limited(retry, IN_FLIGHT, async (p) => {
      const left = await once([p]);
      if (!left.length) return;
      job.refused += 1;
      job.words += normWords(p.text).length;
      await writePassages(job, [{ p, edited: null }]);
    });
  }

  async function translatePass(job) {
    // Failed calls are counted afresh: the translation's connection may answer where reading's did not.
    job.failsInRow = 0;
    job.failed = false;
    const targets = targetsOf(job);
    job.langs = targets.length;
    const have = new Set((await pool.query(
      'SELECT language FROM stream.transcripts WHERE stream_id = $1 AND language = ANY($2)', [job.streamId, targets])).rows.map((r) => r.language));
    job.langsDone = have.size;
    // Sentences of the text as read (a line not edited is read as heard; one with no word kept, not at all).
    const sentences = [];
    for (const p of passagesOf(await sourceLines(job))) {
      const lines = p.lines.map((l) => (l.reading_text === null
        ? { a: l.a, b: l.b, text: l.text, starts: l.w } : { a: l.a, b: l.b, text: l.reading_text, starts: l.reading_starts }));
      for (const s of sentencesOf(lines)) sentences.push({ ...s, speaker: p.lines[0].speaker });
    }
    const groups = groupBy(sentences.map((s, k) => ({ ...s, k })), (s) => pieces(s.text).length, TRANSLATE_GROUP_WORDS);
    for (const lang of targets) {
      if (have.has(lang)) continue;
      if (job.cancelled || job.capped || job.stopped || job.failed) return;
      const system = `${translatePrompt() || defaultPrompt(TRANSLATE_SLOT)}\n\n${translateFormat(lang)}`;
      const done = new Array(sentences.length).fill(null);
      await limited(groups, IN_FLIGHT, async (g) => {
        const payload = g.map((s, i) => ({ i, text: s.text }));
        const has = (m, i) => m instanceof Map && typeof m.get(i) === 'string' && m.get(i).trim() !== '';
        const m = await call(job, TRANSLATE_SLOT, 'translate', system, payload);
        if (m === FAILED) { job.skipped += g.length; return; }
        const got = m instanceof Map ? m : new Map();
        // The sentences an answer left out are asked again once, alone (measured 2026-12-15: about
        // one call in five leaves one out); a failed call is not. One still missing is left out.
        const missing = payload.filter((p) => !has(got, p.i));
        if (missing.length) {
          const again = await call(job, TRANSLATE_SLOT, 'translate', system, missing);
          for (const p of missing) if (has(again, p.i)) got.set(p.i, again.get(p.i));
        }
        g.forEach((s, i) => { if (has(got, i)) done[s.k] = got.get(i).trim(); else job.skipped += 1; });
      });
      // A language stopped in the middle is not kept: half a stream in it would read as a fault.
      if (job.cancelled || job.capped || job.stopped || job.failed) return;
      const cues = [];
      sentences.forEach((s, k) => {
        if (done[k] !== null) for (const c of cutLines(done[k], s.a, s.b)) cues.push({ ...c, speaker: s.speaker, w: null });
      });
      if (!cues.length) continue;
      const row = await sourceRow(job);
      if (!row || row.posted !== job.posted) { job.cancelled = true; return; }
      await store({ streamId: job.streamId, language: lang, cues }, null, job.source);
      job.langsDone += 1;
      await deliver(job.streamId, lang, { youtube: false });
    }
  }

  const summary = (job) => `[after-text] stream ${job.streamId}: passages ${job.passagesDone}/${job.passages}, refused ${job.refused}, `
    + `languages ${job.langsDone}/${job.langs ?? targetsOf(job).length}, spent $${job.spent.toFixed(4)}`;

  async function pass(job) {
    const row = await sourceRow(job);
    if (!row || (row.after_state !== 'reading' && row.after_state !== 'translating')) return;
    job.posted = row.posted;
    job.spent = Number(row.after_spent_usd);
    if (job.spent >= cap()) hitCap(job, false);
    job.timer = setInterval(() => log.log(summary(job)), logEveryMs);
    job.timer.unref?.();
    let state = row.after_state;
    if (state === 'reading') {
      // Only English is read; another language goes on as heard.
      if (job.source === READS) await readingPass(job);
      if (job.cancelled) return;
      state = !job.capped && canTranslate() ? 'translating' : 'done';
      // The state first. Storing the source transcript cleared the stream's track rows
      // (recording-subtitles.js store()), so a track this process does not write (it stops before
      // the deliver below, or between a translation's store and its deliver) has no row, and the
      // sweep (retime()) writes it once the state is 'done'.
      if (!await setState(job, state)) return;
      await deliver(job.streamId, job.source, { youtube: true });
    }
    if (state === 'translating') {
      await translatePass(job);
      if (job.cancelled) return;
      if (!await setState(job, 'done')) return;
    }
    log.log(`${summary(job)}; done (removed ${job.removed} of ${job.words} words, retried ${job.retried}, sentences skipped ${job.skipped}, tokens ${job.tokensIn} in, ${job.tokensOut} out)`);
  }

  /**
   * The pass for a stream whose transcript in the spoken language (as set now) is in 'reading' or
   * 'translating', run to its end (anything else: nothing). One per stream in this process; `run`
   * again while one runs returns it. Resolves the job's counts.
   */
  function run(streamId) {
    const id = String(streamId);
    if (jobs.has(id)) return jobs.get(id).promise;
    const job = {
      streamId: id, source: languages().spoken, langs: null, posted: null, spent: 0, capped: false, stopped: false, cancelled: false, timer: null,
      failsInRow: 0, failed: false, passages: 0, passagesDone: 0, retried: 0, refused: 0, removed: 0, words: 0, langsDone: 0, skipped: 0, tokensIn: 0, tokensOut: 0,
    };
    job.promise = pass(job)
      .catch((e) => { log.warn(`[after-text] stream ${id}: stopped (${e && e.message}); the sweep resumes it`); })
      .finally(() => { if (job.timer) clearInterval(job.timer); if (jobs.get(id) === job) jobs.delete(id); })
      .then(() => job);
    jobs.set(id, job);
    return job.promise;
  }

  /** A new transcript replaced the one a running job works on: it stops at its next step. */
  function cancel(streamId) {
    const job = jobs.get(String(streamId));
    if (job) { job.cancelled = true; jobs.delete(String(streamId)); }
  }

  const running = (streamId) => jobs.has(String(streamId));

  return { canRun, run, cancel, running };
}

module.exports = {
  createAfterStreamText, checkEdit, mapBack, sentencesOf, cutLines, parseNumbered, groupBy,
};
