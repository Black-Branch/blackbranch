// Strips invisible/dangerous unicode: C0 controls (excl. \t, \n, \r),
// DEL, C1 controls, zero-width chars, bidirectional overrides,
// line/paragraph separators, word joiners, BOM.
const INVISIBLE_RE =
  /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2069\uFEFF]/g;
// The same, less what writing needs and stores as written: the zero-width non-joiner and joiner
// (U+200C/D: a family emoji, a rainbow flag, a Persian word) and the ordinary direction marks
// (U+200E LRM, U+200F RLM; U+061C ALM is in neither). The overrides, embeddings and isolates
// still go. Chat lines only (sanitizeChatLine): the word filter reads its own form of the text
// (blacklist.ts filterForm), which removes all of them. Nothing the filter ignores is removed from
// what is stored and shown: Old Hangul, Mongolian and emoji need those characters.
const STORED_INVISIBLE_RE =
  /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u202A-\u202E\u2028\u2029\u2060-\u2069\uFEFF]/g;

/** Does this text show anything? What the word filter reads, trimmed, is not empty. A name or a
 *  line made only of characters that show nothing (a Hangul filler, a soft hyphen, a braille
 *  blank…) is no name / an empty line: the cleaners below return "" for it, which every caller
 *  already refuses (or falls back from). Text that shows something is kept exactly as written. */
export function showsSomething(s: string): boolean {
  return s.replace(INVISIBLE_RE, "").replace(RENDERS_NOTHING_RE, (c) => (RENDERS_A_MARK_RE.test(c) ? c : "")).trim() !== "";
}
// What really renders nothing: the class the filter ignores, but NOT the format characters that
// draw a mark (Unicode's Prepended_Concatenation_Mark set: the Arabic number signs, the end-of-ayah
// mark…; JavaScript has no property for it, so it is listed) and not U+FFFC (drawn as a box).
const RENDERS_NOTHING_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u{2800}]/gu;
const RENDERS_A_MARK_RE = /^[\u{600}-\u{605}\u{6DD}\u{70F}\u{890}\u{891}\u{8E2}\u{110BD}\u{110CD}]$/u;

export function sanitizeDisplayName(raw: string): string {
  const out = raw
    .replace(INVISIBLE_RE, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
  return showsSomething(out) ? out : "";
}

/**
 * `max` defaults to 500 — the general chat-message ceiling every existing
 * caller relies on (the donate route, support tickets/messages/reports).
 * `chat/send/route.ts` passes its own role-aware `charLimit + 1` so the
 * route's own over-limit check (comparing against `charLimit`, not this
 * function's cap) is the thing that actually rejects — this only ever
 * truncates, one past the limit is intentional so lengths above the real
 * ceiling still land on a length the check reads as "over," never clamped
 * down to look exactly at it.
 */
export function sanitizeChatMessage(raw: string, max = 500): string {
  return sanitizeChatLine(raw.replace(INVISIBLE_RE, ""), max);
}

/** A chat line or a poll's words, stored as written: joined emoji whole, a Persian word's
 *  non-joiner and the ordinary direction marks kept (the word filter reads its own form of it,
 *  without them). */
export function sanitizeChatLine(raw: string, max = 500): string {
  const out = raw
    .replace(STORED_INVISIBLE_RE, "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, max);
  return showsSomething(out) ? out : "";
}
