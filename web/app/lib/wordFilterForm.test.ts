// The text the word filter reads (sanitize.ts wordFilterForm): nothing invisible may sit inside a
// blocked word, on any path that judges a person's words — chat, the poll, the forum mirror (and
// the mirror's names). What is STORED and shown is cleaned by main's rules only: people's text in
// scripts that need these characters (Old Hangul, Mongolian, emoji) is kept as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKLIST, classify } from "./blacklist.ts";
import { sanitizeChatMessage, sanitizeDisplayName, wordFilterForm } from "./sanitize.ts";
import { stripComments } from "./sourceText.mjs";

// A real blocked term, never written out here.
const term = BLOCKLIST.find((e) => e.severity === 4 && e.term.length >= 4)!.term;
const inside = (ch: string) => term.slice(0, 2) + ch + term.slice(2);
// Every one shows as nothing (or nearly) inside a word. The second row is the security seat's
// round 3: still passing then. Written as escapes so the list can be read.
const INVISIBLE = [
  "\u{AD}", "\u{34F}", "\u{180E}", "\u{FE0F}", "\u{3164}", "\u{E0061}", "\u{200B}", "\u{2060}", "\u{115F}", "\u{FFA0}", "\u{FE00}",
  "\u{61C}", "\u{180B}", "\u{180F}", "\u{17B5}", "\u{1D173}", "\u{FFF9}",
];

test("every invisible character inside a blocked word is caught by the filter's form of the text", () => {
  assert.notEqual(classify(term).action, "allow", "vacuity: the term itself is blocked");
  for (const ch of INVISIBLE) {
    assert.notEqual(classify(wordFilterForm(inside(ch))).action, "allow", `U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`);
    // A whole run of them, too.
    assert.notEqual(classify(wordFilterForm(inside(ch + ch + ch))).action, "allow", `U+${ch.codePointAt(0)!.toString(16).toUpperCase()} x3`);
  }
});

test("the filter's reading drops the whole class (Default_Ignorable_Code_Point and Cf), not a list — a character added to Unicode later is covered", () => {
  // Every code point of the class, inside the word: none gets it through.
  const re = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
  let n = 0;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    if (!re.test(ch)) continue;
    n++;
    if (classify(wordFilterForm(inside(ch))).action === "allow") assert.fail(`U+${cp.toString(16).toUpperCase()}`);
  }
  assert.ok(n > 400, `vacuity: the class has its hundreds of members (${n})`);
});

test("what is stored and shown is NOT widened: Old Hangul with a filler, Mongolian with its vowel separator, a keycap, a red heart and a tag-flag emoji are kept exactly as written", () => {
  const kept = [
    "\u{115F}ᅡᆨ", // a Hangul syllable written with the choseong filler (Old Hangul style)
    "ᄀ\u{1160}", // a lead consonant with the jungseong filler
    "ᠪᠠ\u{180E}ᠨ", // Mongolian with U+180E
    "1\u{FE0F}⃣", // keycap one
    "❤\u{FE0F}", // red heart
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", // the England flag
    "co\u{AD}operate", // a soft hyphen
  ];
  for (const s of kept) {
    assert.equal(sanitizeChatMessage(s), s, `chat line: ${[...s].map((c) => c.codePointAt(0)!.toString(16)).join(" ")}`);
    assert.equal(sanitizeDisplayName(s), s, `name: ${[...s].map((c) => c.codePointAt(0)!.toString(16)).join(" ")}`);
  }
});

test("chat and the poll judge the filter's form of the text (the same one function); the mirror's text and names too", () => {
  const web = process.cwd();
  for (const f of ["app/api/chat/send/route.ts", "app/api/poll/start/route.ts"]) {
    assert.match(stripComments(readFileSync(join(web, f), "utf8")), /classify\(wordFilterForm\(/, f);
  }
  const mirror = stripComments(readFileSync(join(web, "app/lib/forumMirror/mirror.ts"), "utf8"));
  assert.match(mirror, /const clean = wordFilterForm\(text\)/);
  // The names (both directions) are judged by the same `filtered`.
  assert.match(mirror, /return filtered\(name\) \? SITE_FALLBACK : name;/);
  assert.match(mirror, /const inNameOk = \(a: DiscordAuthor\) => \{ const n = sanitizeDisplayName\([^\n]*\); return !!n && !filtered\(n\); \};/);
});

// ── Text that shows NOTHING (the lead, after round 3): refused as empty, never stored as a blank ──
// main already accepted these (its cleaner keeps U+3164, U+115F, U+1160, U+FFA0, U+00AD, U+2800):
// an old hole, not one this round opened.
const BLANKS = ["\u{3164}", "\u{115F}", "\u{1160}", "\u{FFA0}", "\u{3164}\u{3164}\u{3164}", "\u{AD}", "\u{2800}", " \u{3164} \u{180E} ", "\u{FE0F}", "\u{E0061}\u{E007F}", "\u{200B}"];

test("a name or a chat line made only of characters that show nothing is empty (so every caller refuses it, or falls back)", () => {
  for (const b of BLANKS) {
    const hex = [...b].map((c) => c.codePointAt(0)!.toString(16)).join(" ");
    assert.equal(sanitizeDisplayName(b), "", `name: ${hex}`);
    assert.equal(sanitizeChatMessage(b), "", `chat line: ${hex}`);
  }
  // Something visible beside them: kept exactly as written (nothing is stripped from people's text).
  for (const s of ["\u{3164}a", "Mod\u{3164}", "\u{2764}\u{FE0F}", "1\u{FE0F}\u{20E3}", "\u{115F}\u{1161}\u{11A8}"]) {
    assert.equal(sanitizeDisplayName(s), s);
    assert.equal(sanitizeChatMessage(s), s);
  }
});

test("seat round 4: a format character that DOES show (the prepended concatenation marks: Arabic number signs, the end-of-ayah mark…) and U+FFFC (a box) are something — a name or line of only them is kept", () => {
  // Unicode's Prepended_Concatenation_Mark set (PropList.txt), and the object replacement box.
  for (const s of ["\u{600}", "\u{601}", "\u{602}", "\u{603}", "\u{604}", "\u{605}", "\u{6DD}", "\u{70F}", "\u{890}", "\u{891}", "\u{8E2}", "\u{110BD}", "\u{110CD}", "\u{FFFC}"]) {
    assert.equal(sanitizeDisplayName(s), s, `name U+${s.codePointAt(0)!.toString(16)}`);
    assert.equal(sanitizeChatMessage(s), s, `line U+${s.codePointAt(0)!.toString(16)}`);
  }
});

const src = (f: string) => stripComments(readFileSync(join(process.cwd(), f), "utf8"));
test("every entry point refuses the empty result, or falls back to its neutral name", () => {
  // The site profile: a refusal.
  assert.match(src("app/api/me/displayname/route.ts"), /const name = sanitizeDisplayName\([^\n]*\);\s*if \(!name\) return new Response\("Invalid display name", \{ status: 400 \}\);/);
  // The Matrix reconcile path (the security read's S8d): an empty name is no name (the old one stays).
  assert.match(src("app/lib/matrixProfile.ts"), /sanitizeDisplayName\(displayNameRaw\) \|\| null/);
  // Chat: a refusal. The poll: an empty question refused, empty options dropped.
  assert.match(src("app/api/chat/send/route.ts"), /const rawMessage = sanitizeChatMessage\([^\n]*\);\s*if \(!rawMessage\) return new Response\("Bad Request", \{ status: 400 \}\);/);
  const poll = src("app/api/poll/start/route.ts");
  assert.match(poll, /sanitizeChatMessage\(String\(o \?\? ""\), 100\)\)\.filter\(Boolean\)/);
  assert.match(poll, /if \(!question \|\| options\.length < 2\)/);
  // The forum mirror: a site name → "Site member"; a Discord name → not shown (the relay's "Discord member").
  assert.match(src("app/lib/forumMirror/mirror.ts"), /webhookName\(sanitizeDisplayName\(raw\), SITE_FALLBACK\)/);
  assert.match(readFileSync(join(process.cwd(), "../install/ooye/forum.js"), "utf8"), /const FALLBACK_NAME = "Discord member"/);
});

// Vacuity anchor (END of the file): the scans above read real files, and both cleaners end on the
// "shows something" check.
test("vacuity: the scanned files are the real ones, and both cleaners end on the 'shows something' check", () => {
  for (const f of ["app/api/me/displayname/route.ts", "app/lib/matrixProfile.ts", "app/api/chat/send/route.ts", "app/api/poll/start/route.ts", "app/lib/forumMirror/mirror.ts"]) {
    assert.ok(src(f).length > 1000, f);
  }
  assert.equal((src("app/lib/sanitize.ts").match(/return showsSomething\(out\) \? out : "";/g) ?? []).length, 2);
});
