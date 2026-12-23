// A chat message the streamer reads aloud, recognised in his live words (captions.js calls it on the
// `mic` source as each word of his arrives). The pure rule only: no I/O, no clock, no other module,
// so it can be run as it is from plain node over kept words.
//
// HOW THE OWNER'S PC CALLS IT (the replay over the kept live words, compared with the replay's counts):
//   const { tokens, recognise } = require('<repo>/stream-api/read-aloud.js');
//   const last = new Map();                       // message key → ms of its last recognition
//   const said = [];                              // his tokens so far, in spoken order
//   for (const word of liveMicWords) {            // { id, w, b } in spoken order, b = its end in ms
//     for (const tok of tokens(word.w)) said.push({ tok, id: word.id });
//     const hit = recognise({ words: said, messages, now: word.b, last });
//     if (hit) last.set(hit.key, word.b);         // the caller records the hit; recognise never mutates
//   }
// with `messages` the chat lines as [{ key, ts, toks: tokens(text) }] (ts in ms; any order). It
// looks only at the last token of `words` and the messages of the last 90 s (and up to 5 s ahead,
// for clock slack between two machines), so pass the whole list or only its tail: the same answer.
//
// THE RULE (measured on seven streams, 2026-12-13; the replay's `starts` and `run`):
//   A, the start: his last three tokens are three consecutive tokens of the message beginning at its
//      first, second or third token, at least one not a function word (messages of 3+ tokens).
//   B, anywhere: four of the message's tokens, in order, lie within his last seven tokens and within
//      seven tokens of the message ending at his last one, at least two not function words
//      (messages of 4+ tokens).
//   One recognition per message per 20 s; two messages at the same word: the newer one.

'use strict';

const TOKEN = /[a-z0-9]+(?:'[a-z0-9]+)*/g;

/** The install's English function words: a run of only these is too common to tell a read. */
const FUNCTION_WORDS = new Set([
  'a', 'am', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  "don't", 'for', 'from', 'get', 'go', 'got', 'had', 'has', 'have', 'he', "he's", 'her', 'here', 'him', 'his',
  'how', 'i', "i'm", 'if', 'in', 'is', 'it', "it's", 'its', 'just', 'like', 'me', 'my', 'no', 'not', 'of', 'oh',
  'ok', 'okay', 'on', 'or', 'our', 'she', 'should', 'so', 'that', 'the', 'their', 'them', 'there', 'these',
  'they', 'this', 'those', 'to', 'uh', 'um', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why',
  'will', 'with', 'would', 'yeah', 'yes', 'you', "you're", 'your',
]);

const AGE_MS = 90_000;
const AHEAD_MS = 5_000;
const COOL_MS = 20_000;
const A_RUN = 3;
const A_STARTS = 3;
const B_NEED = 4;
const B_SPAN = 7;
const B_CONTENT = 2;

/** Lower-cased words, apostrophes kept inside a word, every other mark a break. */
function tokens(text) {
  return String(text ?? '').toLowerCase().replace(/’/g, "'").match(TOKEN) ?? [];
}

const content = (tok) => !FUNCTION_WORDS.has(tok);

/** The longest in-order match of a in b: [[index in a, index in b], ...] in order (the replay's _lcs,
 *  the same tie-breaks, so the same pairs). */
function lcs(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      dp[i + 1][j + 1] = a[i] === b[j] ? dp[i][j] + 1 : Math.max(dp[i][j + 1], dp[i + 1][j]);
    }
  }
  const out = [];
  let i = n;
  let j = m;
  while (i && j) {
    if (a[i - 1] === b[j - 1] && dp[i][j] === dp[i - 1][j - 1] + 1) { out.push([i - 1, j - 1]); i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
    else j--;
  }
  return out.reverse();
}

/** Rule A on one message at his last token k: the hit or null. */
function ruleA(said, k, toks) {
  if (k < A_RUN - 1 || toks.length < A_RUN) return null;
  for (let o = 0; o < A_STARTS && o + A_RUN <= toks.length; o++) {
    let same = true;
    let real = 0;
    for (let i = 0; i < A_RUN; i++) {
      const t = said[k - A_RUN + 1 + i];
      if (t !== toks[o + i]) { same = false; break; }
      if (content(t)) real++;
    }
    if (same && real >= 1) {
      const pairs = [];
      for (let i = 0; i < A_RUN; i++) pairs.push([k - A_RUN + 1 + i, o + i]);
      return pairs;
    }
  }
  return null;
}

/** Rule B on one message at his last token k: the hit or null. */
function ruleB(said, k, toks) {
  if (toks.length < B_NEED) return null;
  const w0 = Math.max(0, k - B_SPAN + 1);
  const win = said.slice(w0, k + 1);
  for (let j = 0; j < toks.length; j++) {
    if (toks[j] !== said[k]) continue;
    const p0 = Math.max(0, j - B_SPAN + 1);
    const pairs = lcs(toks.slice(p0, j + 1), win);
    if (pairs.length >= B_NEED && pairs.filter(([, w]) => content(win[w])).length >= B_CONTENT) {
      // Both lists end in the same token, so the match always pairs his last token with message token j.
      return pairs.map(([m, w]) => [w0 + w, p0 + m]);
    }
  }
  return null;
}

/**
 * Is his last token the moment a chat message is recognised as read aloud?
 * @param {object} o
 * @param {{ tok: string, id?: string|number }[]} o.words  his tokens in spoken order (a word may hold several)
 * @param {{ key: string, ts: number, toks: string[] }[]} o.messages  the chat lines it may be (ts: ms)
 * @param {number} o.now  ms, on the messages' clock
 * @param {Map<string, number>} o.last  message key → ms of its last recognition (read only here)
 * @returns {{ key: string, fromIdx: number, toIdx: number, msgIdx: number, pairs: [number, number][] } | null}
 *   fromIdx/toIdx: indices into `words` of the first matched token and the last one (always his last);
 *   msgIdx: the message token his last one is; pairs: every matched [index in words, index in message].
 */
function recognise({ words, messages, now, last }) {
  const k = words.length - 1;
  if (k < 0) return null;
  const said = words.map((x) => x.tok);
  let best = null;
  messages.forEach((msg, order) => {
    if (!(msg.ts >= now - AGE_MS && msg.ts <= now + AHEAD_MS)) return;
    if ((last.get(msg.key) ?? -Infinity) > now - COOL_MS) return;
    const pairs = ruleA(said, k, msg.toks) ?? ruleB(said, k, msg.toks);
    if (!pairs) return;
    // The newer message wins; at the same stamp, the later in the list.
    if (best && (msg.ts < best.ts || (msg.ts === best.ts && order < best.order))) return;
    best = { ts: msg.ts, order, hit: { key: msg.key, fromIdx: pairs[0][0], toIdx: k, msgIdx: pairs[pairs.length - 1][1], pairs } };
  });
  return best ? best.hit : null;
}

module.exports = { tokens, recognise, FUNCTION_WORDS };
