// Behavior › Profanity filter.
// A VIEWER's choice, applied in their own browser: common English swear words
// become asterisks of the same length and the message stays. Off by default.
//
// Not the moderation list. app/lib/blacklist.ts decides what may be SENT
// (slurs are blocked or held there, ordinary swearing deliberately allowed);
// this only hides ordinary swearing from a reader who asked for it.
//
// Whole words only, each with its common endings spelled out — a bare substring
// match would eat "Scunthorpe", "class" and "cocktail".
//
// PURE and import-free: node --test imports it directly.

const FORMS = [
  "(?:mother)?fuck(?:s|ed|er|ers|ing|in|ery|face|head|wit)?",
  "(?:bull|horse|dip|chicken)?shit(?:s|ty|ting|ted|head|heads|show)?",
  "(?:dumb|jack|smart|fat|lazy)?ass(?:es|hole|holes|hat|hats)?",
  "arse(?:hole|holes)?",
  "bitch(?:es|y|ing|ed)?",
  "cunts?",
  // Bare "dick", "cock" and "prick" are names and plain words ("Dick Cheney",
  // "Moby Dick", "the cock crowed") on a political stream — compounds only.
  "dickheads?",
  "cocksuckers?",
  "piss(?:ed|es|ing)?",
  "bastards?",
  "(?:god)?damn(?:ed|it)?",
  "crap(?:py)?",
  "twats?",
  "wank(?:er|ers|ing)?",
  "sluts?",
  "whores?",
  "bollocks",
  "douche(?:bag|bags|s)?",
];

const RE = new RegExp(`\\b(?:${FORMS.join("|")})\\b`, "gi");

// Characters that draw nothing: Unicode's format characters (zero-width joiner and non-joiner, the
// direction marks, the soft hyphen, the word joiner…) and the variation selectors. Chat lines keep
// them as written (since 2026-12-14), so one inside a word would split it for the match; the words
// are found in the text with them taken out (2026-12-16).
const INVISIBLE = /[\p{Cf}︀-️\u{E0100}-\u{E01EF}]/u;

/** `text` with every listed swear word replaced by asterisks of its length. Everything else is
 *  drawn as written, invisible characters included. */
export function maskProfanity(text: string): string {
  if (!INVISIBLE.test(text)) return text.replace(RE, (w) => "*".repeat(w.length));
  // The visible text, and where each of its code units sits in the original.
  const at: number[] = [];
  let seen = "";
  let i = 0;
  for (const ch of text) {
    if (!INVISIBLE.test(ch)) {
      seen += ch;
      for (let k = 0; k < ch.length; k++) at.push(i + k);
    }
    i += ch.length;
  }
  let out = "";
  let from = 0;
  for (const m of seen.matchAll(RE)) {
    const start = at[m.index]!;
    const end = at[m.index + m[0].length - 1]! + 1;
    out += text.slice(from, start) + "*".repeat(m[0].length);
    from = end;
  }
  return out + text.slice(from);
}
