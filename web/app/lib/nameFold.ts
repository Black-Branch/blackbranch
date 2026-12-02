// Names that LOOK the same count as the same when a moderator's typed name is matched (task 111):
// a troll who names themselves with a Cyrillic "о" or a zero-width space to look like a regular must
// make the search answer "several, pick one", never a silent ban on the regular; and a moderator who
// types the Latin spelling still finds the troll. For MATCHING ONLY: a folded name is never shown,
// never stored.
//
// ONE rule with one result wherever it runs — the browser, the server and the database
// (stream.name_fold, migrate-v196.sql, whose body is nameFoldFunctionSql() byte for byte):
//   1. Unicode compatibility decomposition (NFKD): full-width letters, ligatures, styled "math"
//      letters and the like become their plain letters, and accents come apart;
//   2. every code point in STRIP is dropped: the combining marks (Mn, Me: after NFKD, the accents),
//      every Default_Ignorable_Code_Point (zero-width spaces and joiners, direction marks, tag
//      characters, variation selectors, Hangul fillers, the shorthand format controls…), the
//      control characters (Cc) and the Braille blank U+2800, which draws nothing and is in none of
//      those. STRIP is derived from those Unicode properties (nameFold.test.ts re-derives it from the
//      running engine's \p{…} and says when they part);
//   3. upper-case Cyrillic and Greek letters that look like Latin capitals become those capitals;
//   4. lower case by Unicode's own mapping, never the database's locale: `lower(… COLLATE
//      pg_c_utf8)` (Postgres 17+, the built-in provider) on the database side;
//   5. lower-case Cyrillic and Greek letters that look like Latin letters become those letters.
// Changing anything here changes the database's function and its index: a new migration.
// Not covered (said in the report): letters a keyboard types (0 for O, 1 or I for l, rn for m),
// scripts beyond Latin / Cyrillic / Greek, and look-alikes outside the short tables below.
//
// Relative imports only: node --test loads this with no "@/" alias.

/** What step 2 drops, as hex code point ranges (Mn ∪ Me ∪ Default_Ignorable_Code_Point ∪ Cc ∪
 *  U+2800, Unicode 17.0; U+0000 cannot be in a Postgres text at all). */
const STRIP =
  "0001-001F,007F-009F,00AD,0300-036F,0483-0489,0591-05BD,05BF,05C1-05C2,05C4-05C5,05C7,0610-061A,"
  + "061C,064B-065F,0670,06D6-06DC,06DF-06E4,06E7-06E8,06EA-06ED,0711,0730-074A,07A6-07B0,07EB-07F3,"
  + "07FD,0816-0819,081B-0823,0825-0827,0829-082D,0859-085B,0897-089F,08CA-08E1,08E3-0902,093A,093C,"
  + "0941-0948,094D,0951-0957,0962-0963,0981,09BC,09C1-09C4,09CD,09E2-09E3,09FE,0A01-0A02,0A3C,"
  + "0A41-0A42,0A47-0A48,0A4B-0A4D,0A51,0A70-0A71,0A75,0A81-0A82,0ABC,0AC1-0AC5,0AC7-0AC8,0ACD,"
  + "0AE2-0AE3,0AFA-0AFF,0B01,0B3C,0B3F,0B41-0B44,0B4D,0B55-0B56,0B62-0B63,0B82,0BC0,0BCD,0C00,0C04,"
  + "0C3C,0C3E-0C40,0C46-0C48,0C4A-0C4D,0C55-0C56,0C62-0C63,0C81,0CBC,0CBF,0CC6,0CCC-0CCD,0CE2-0CE3,"
  + "0D00-0D01,0D3B-0D3C,0D41-0D44,0D4D,0D62-0D63,0D81,0DCA,0DD2-0DD4,0DD6,0E31,0E34-0E3A,0E47-0E4E,"
  + "0EB1,0EB4-0EBC,0EC8-0ECE,0F18-0F19,0F35,0F37,0F39,0F71-0F7E,0F80-0F84,0F86-0F87,0F8D-0F97,"
  + "0F99-0FBC,0FC6,102D-1030,1032-1037,1039-103A,103D-103E,1058-1059,105E-1060,1071-1074,1082,"
  + "1085-1086,108D,109D,115F-1160,135D-135F,1712-1714,1732-1733,1752-1753,1772-1773,17B4-17B5,"
  + "17B7-17BD,17C6,17C9-17D3,17DD,180B-180F,1885-1886,18A9,1920-1922,1927-1928,1932,1939-193B,"
  + "1A17-1A18,1A1B,1A56,1A58-1A5E,1A60,1A62,1A65-1A6C,1A73-1A7C,1A7F,1AB0-1ADD,1AE0-1AEB,1B00-1B03,"
  + "1B34,1B36-1B3A,1B3C,1B42,1B6B-1B73,1B80-1B81,1BA2-1BA5,1BA8-1BA9,1BAB-1BAD,1BE6,1BE8-1BE9,1BED,"
  + "1BEF-1BF1,1C2C-1C33,1C36-1C37,1CD0-1CD2,1CD4-1CE0,1CE2-1CE8,1CED,1CF4,1CF8-1CF9,1DC0-1DFF,"
  + "200B-200F,202A-202E,2060-206F,20D0-20F0,2800,2CEF-2CF1,2D7F,2DE0-2DFF,302A-302D,3099-309A,3164,"
  + "A66F-A672,A674-A67D,A69E-A69F,A6F0-A6F1,A802,A806,A80B,A825-A826,A82C,A8C4-A8C5,A8E0-A8F1,A8FF,"
  + "A926-A92D,A947-A951,A980-A982,A9B3,A9B6-A9B9,A9BC-A9BD,A9E5,AA29-AA2E,AA31-AA32,AA35-AA36,AA43,"
  + "AA4C,AA7C,AAB0,AAB2-AAB4,AAB7-AAB8,AABE-AABF,AAC1,AAEC-AAED,AAF6,ABE5,ABE8,ABED,FB1E,FE00-FE0F,"
  + "FE20-FE2F,FEFF,FFA0,FFF0-FFF8,101FD,102E0,10376-1037A,10A01-10A03,10A05-10A06,10A0C-10A0F,"
  + "10A38-10A3A,10A3F,10AE5-10AE6,10D24-10D27,10D69-10D6D,10EAB-10EAC,10EFA-10EFF,10F46-10F50,"
  + "10F82-10F85,11001,11038-11046,11070,11073-11074,1107F-11081,110B3-110B6,110B9-110BA,110C2,"
  + "11100-11102,11127-1112B,1112D-11134,11173,11180-11181,111B6-111BE,111C9-111CC,111CF,1122F-11231,"
  + "11234,11236-11237,1123E,11241,112DF,112E3-112EA,11300-11301,1133B-1133C,11340,11366-1136C,"
  + "11370-11374,113BB-113C0,113CE,113D0,113D2,113E1-113E2,11438-1143F,11442-11444,11446,1145E,"
  + "114B3-114B8,114BA,114BF-114C0,114C2-114C3,115B2-115B5,115BC-115BD,115BF-115C0,115DC-115DD,"
  + "11633-1163A,1163D,1163F-11640,116AB,116AD,116B0-116B5,116B7,1171D,1171F,11722-11725,11727-1172B,"
  + "1182F-11837,11839-1183A,1193B-1193C,1193E,11943,119D4-119D7,119DA-119DB,119E0,11A01-11A0A,"
  + "11A33-11A38,11A3B-11A3E,11A47,11A51-11A56,11A59-11A5B,11A8A-11A96,11A98-11A99,11B60,11B62-11B64,"
  + "11B66,11C30-11C36,11C38-11C3D,11C3F,11C92-11CA7,11CAA-11CB0,11CB2-11CB3,11CB5-11CB6,11D31-11D36,"
  + "11D3A,11D3C-11D3D,11D3F-11D45,11D47,11D90-11D91,11D95,11D97,11EF3-11EF4,11F00-11F01,11F36-11F3A,"
  + "11F40,11F42,11F5A,13440,13447-13455,1611E-16129,1612D-1612F,16AF0-16AF4,16B30-16B36,16F4F,"
  + "16F8F-16F92,16FE4,1BC9D-1BC9E,1BCA0-1BCA3,1CF00-1CF2D,1CF30-1CF46,1D167-1D169,1D173-1D182,"
  + "1D185-1D18B,1D1AA-1D1AD,1D242-1D244,1DA00-1DA36,1DA3B-1DA6C,1DA75,1DA84,1DA9B-1DA9F,1DAA1-1DAAF,"
  + "1E000-1E006,1E008-1E018,1E01B-1E021,1E023-1E024,1E026-1E02A,1E08F,1E130-1E136,1E2AE,1E2EC-1E2EF,"
  + "1E4EC-1E4EF,1E5EE-1E5EF,1E6E3,1E6E6,1E6EE-1E6EF,1E6F5,1E8D0-1E8D6,1E944-1E94A,E0000-E0FFF";

/** Capitals that look like Latin capitals: Cyrillic А В Е Ѕ І Ј К М Н О Р С Т Х У Ԝ Ԛ, then Greek
 *  Α Β Ε Ζ Η Ι Κ Μ Ν Ο Ρ Τ Υ Χ (escaped, so no look-alike hides in this file). */
const UPPER_FROM = "\u0410\u0412\u0415\u0405\u0406\u0408\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0423\u051C\u051A"
  + "\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7";
const UPPER_TO = "ABESIJKMHOPCTXYWQ" + "ABEZHIKMNOPTYX";
/** Small letters that look like Latin small letters: Cyrillic а е о р с у х ѕ і ј ԁ һ ӏ ԛ ԝ к, then
 *  Greek ο ι κ ν ρ υ χ; last, the Greek final sigma ς as σ (JS lowers a word-final Σ to ς,
 *  Postgres never does: without it the two folds of one name differ). */
const LOWER_FROM = "\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u0501\u04BB\u04CF\u051B\u051D\u043A"
  + "\u03BF\u03B9\u03BA\u03BD\u03C1\u03C5\u03C7" + "\u03C2";
const LOWER_TO = "aeopcyxsijdhlqwk" + "oikvpux" + "\u03C3";

if ([...UPPER_FROM].length !== [...UPPER_TO].length || [...LOWER_FROM].length !== [...LOWER_TO].length) {
  throw new Error("nameFold: look-alike tables differ");
}

/** STRIP as [low, high] code point pairs. @test-only the fold and its SQL read it here; the test re-derives it. */
export const STRIP_RANGES: readonly (readonly [number, number])[] = STRIP.split(",").map((r) => {
  const [a, b] = r.split("-");
  return [parseInt(a!, 16), parseInt(b ?? a!, 16)] as const;
});

const hex = (n: number, w: number) => n.toString(16).toUpperCase().padStart(w, "0");
const STRIP_RE = new RegExp(`[${STRIP_RANGES.map(([a, b]) => (a === b ? `\\u{${hex(a, 4)}}` : `\\u{${hex(a, 4)}}-\\u{${hex(b, 4)}}`)).join("")}]`, "gu");
const UPPER = new Map([...UPPER_FROM].map((c, i) => [c, [...UPPER_TO][i]!]));
const LOWER = new Map([...LOWER_FROM].map((c, i) => [c, [...LOWER_TO][i]!]));
const swap = (s: string, map: Map<string, string>) => [...s].map((c) => map.get(c) ?? c).join("");

/** The matching key of a name: equal keys = names a person cannot tell apart (see the head).
 *  @test-only every match is decided by the database's stream.name_fold, on BOTH sides (the typed
 *  name too: modTargetName.ts); this twin is how the tests state the rule without a database and
 *  prove the database's function agrees with it over every code point. */
export function foldName(s: string): string {
  const plain = s.normalize("NFKD").replace(STRIP_RE, "");
  return swap(swap(plain, UPPER).toLowerCase(), LOWER);
}

/** The fold in the database, over a column or expression (a trusted identifier: never a person's
 *  text; a person's text goes in as a bound parameter, `foldSql("$1::text")`). */
export function foldSql(expr: string): string {
  return `stream.name_fold(${expr})`;
}

/** A string as a Postgres Unicode-escape literal (U&'…'): every non-ASCII letter as its code point. */
const pgLiteral = (s: string) => `U&'${[...s].map((c) => (c.codePointAt(0)! < 0x80 ? c : `\\${hex(c.codePointAt(0)!, 4)}`)).join("")}'`;

/** A code point as a Postgres regular expression escape. */
const pgEscape = (n: number) => (n > 0xFFFF ? `\\U${hex(n, 8)}` : `\\u${hex(n, 4)}`);

/** The database's twin of foldName, as the CREATE statement migrate-v196.sql holds byte for byte.
 *  @test-only the migration's text is checked against it; written there by hand from its output. */
export function nameFoldFunctionSql(): string {
  const strip = STRIP_RANGES.map(([a, b]) => (a === b ? pgEscape(a) : `${pgEscape(a)}-${pgEscape(b)}`)).join("");
  return [
    "CREATE OR REPLACE FUNCTION stream.name_fold(name text) RETURNS text",
    "  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE",
    `  RETURN translate(lower(translate(regexp_replace(normalize(name, NFKD), '[${strip}]', '', 'g'), ${pgLiteral(UPPER_FROM)}, '${UPPER_TO}') COLLATE pg_c_utf8), ${pgLiteral(LOWER_FROM)}, ${pgLiteral(LOWER_TO)});`,
  ].join("\n");
}
