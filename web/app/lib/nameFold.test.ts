// The look-alike fold (nameFold.ts): what counts as the same name when a moderator's typed name is
// matched, and the SQL twin agreeing with it character for character on a real Postgres.
// The database half runs with SQL_PARSE_DATABASE_URL pointing at a throwaway (never prod).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import * as F from "./nameFold.ts";
const { foldName } = F;

// Made-up names, each written with code points so no look-alike hides in this file.
const CYR_O = "о", CYR_A = "а", CYR_B_UP = "В", GREEK_O_UP = "Ο", ZWSP = "​", ZWJ = "‍";

const SAME: [string, string, string][] = [
  ["capitals", "Bob", "bob"],
  ["a Cyrillic small o", `B${CYR_O}b`, "bob"],
  ["a Cyrillic capital В and a Greek capital Ο", `${CYR_B_UP}${GREEK_O_UP}B`, "bob"],
  ["a zero-width space inside", `Bo${ZWSP}b`, "bob"],
  ["a zero-width joiner at the end", `bob${ZWJ}`, "bob"],
  ["an accent (combining)", "Bób", "bob"],
  ["an accent (precomposed)", "Bób", "bob"],
  ["full-width letters", "Ｂｏｂ", "bob"],
  ["styled math letters", "\u{1D401}\u{1D428}\u{1D41B}", "bob"],
  ["a ligature", "ﬁsh", "fish"],
  ["Cyrillic a and e", `M${CYR_A}plе`, "maple"],
  ["a soft hyphen", "ma­ple", "maple"],
  // JS lowers a word-final capital sigma to the final form, Postgres never does: both fold to one.
  ["a word-final Greek capital sigma", "\u03A3\u0391\u03A3", "\u03C3a\u03C3"],
  // Fix round 2: every invisible or blank-looking code point is dropped (derived from Unicode's own
  // properties, below), not only the ones a hand list named.
  ["a tag character", "bob\u{E0041}", "bob"],
  ["the cancel tag", "b\u{E007F}ob", "bob"],
  ["the Braille blank", "bo\u2800b", "bob"],
  ["a shorthand format control", "b\u{1BCA0}ob", "bob"],
  ["a Hangul filler", "\u3164bob", "bob"],
  ["a Mongolian vowel separator", "bo\u180Eb", "bob"],
  ["a control character", "bo\u0007b", "bob"],
];

for (const [what, typed, key] of SAME) {
  test(`fold: ${what} → "${key}"`, () => assert.equal(foldName(typed), key));
}

test("fold: what a keyboard types stays different (0 for O, 1 for l, rn for m)", () => {
  assert.notEqual(foldName("B0b"), foldName("Bob"));
  assert.notEqual(foldName("ma1e"), foldName("male"));
  assert.notEqual(foldName("rnaple"), foldName("maple"));
  assert.notEqual(foldName("Bob"), foldName("Rob"));
});

test("fold: letters outside the tables are kept, only lowered", () => {
  assert.equal(foldName("ДЖ"), "дж"); // Cyrillic Д Ж: no Latin twin
  assert.equal(foldName("Kai_99"), "kai_99");
});

// ─── fix round 2: one rule, one result, wherever it runs ───────────────────────

test("fix 2: the strip set is Unicode's own: Mn, Me, Default_Ignorable_Code_Point, Cc and the Braille blank", () => {
  const ranges = (F as unknown as { STRIP_RANGES?: readonly (readonly [number, number])[] }).STRIP_RANGES;
  assert.ok(ranges?.length, "nameFold.ts has no STRIP_RANGES");
  const inStrip = (c: number) => ranges!.some(([a, b]) => c >= a && c <= b);
  const want = /[\p{Mn}\p{Me}\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/u;
  const off: string[] = [];
  for (let c = 1; c <= 0x10FFFF; c++) {
    if (c >= 0xD800 && c <= 0xDFFF) continue;
    if (want.test(String.fromCodePoint(c)) !== inStrip(c)) off.push(c.toString(16));
  }
  // A newer Unicode in this engine moves the properties: regenerate STRIP and write a new migration.
  assert.deepEqual(off, [], `STRIP and this engine's Unicode (${process.versions.unicode}) part on ${off.length} code points: ${off.slice(0, 20).join(" ")}`);
});

test("fix 2: the database's function in migrate-v196.sql is nameFoldFunctionSql() byte for byte", () => {
  const text = (F as unknown as { nameFoldFunctionSql?: () => string }).nameFoldFunctionSql?.();
  assert.ok(text, "nameFold.ts has no nameFoldFunctionSql");
  const migration = readFileSync(new URL("../../../migrations/migrate-v196.sql", import.meta.url), "utf8");
  assert.ok(migration.includes(`\n${text}\n`), "the migration's stream.name_fold is not the fold this module runs");
  // Tail anchor: the file was read to its end.
  assert.match(migration, /COMMIT;\n$/);
});

// The code points that may differ, and why. Every one is NEW in Unicode 17.0, which this engine
// knows and Postgres 18 does not yet (its tables are Unicode 16.0): Postgres neither decomposes nor
// lowers them. Harmless BECAUSE no match ever mixes the two folds: the typed name is folded by the
// database's own function like every column it meets (modTargetName.ts), so such a letter only
// keeps two spellings apart that this engine would join — each spelling finds exactly the person
// who wrote it (modTargetName.db.test.ts proves it on a real database, both orders).
//   A7CE A7D2 A7D4 (Latin capital letters added in 17.0), A7F1 (a modifier capital S added in 17.0,
//   NFKD → S), 16EA0–16EB8 (Beria Erfe capital letters, a script added in 17.0).
const MAY_DIFFER = new Set<number>([0xA7CE, 0xA7D2, 0xA7D4, 0xA7F1, ...Array.from({ length: 0x16EB8 - 0x16EA0 + 1 }, (_, i) => 0x16EA0 + i)]);

/** Every assigned code point below U+30000 and in plane 14 (tags, variation selectors), one per name. */
function everyCodePoint(): number[] {
  const out: number[] = [];
  const unassigned = /[\p{Cn}\p{Co}\p{Cs}]/u;
  for (let c = 1; c <= 0x2FFFF; c++) if (!(c >= 0xD800 && c <= 0xDFFF) && !unassigned.test(String.fromCodePoint(c))) out.push(c);
  for (let c = 0xE0000; c <= 0xE0FFF; c++) if (!unassigned.test(String.fromCodePoint(c))) out.push(c);
  return out;
}

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");

// Production's database is C.UTF-8 with the libc provider; a product install's is the image's
// default (pgvector/pgvector:pg18: en_US.utf8, libc). A database made with LOCALE 'C' lowers ASCII
// only under lower() alone: the case the fold must not depend on. Both are made fresh here, with
// the function exactly as the migration writes it.
test("fix 2: the browser's fold and the database's are one, on a LOCALE 'C' database and on the default — real Postgres", { skip: unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false }, async () => {
  const migration = readFileSync(new URL("../../../migrations/migrate-v196.sql", import.meta.url), "utf8");
  const fn = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION stream.name_fold"), migration.indexOf(");\n", migration.indexOf("RETURN translate")) + 2);
  assert.match(fn, /^CREATE OR REPLACE FUNCTION stream\.name_fold[\s\S]*\);$/);
  const cps = everyCodePoint();
  assert.ok(cps.length > 140_000, `only ${cps.length} code points compared`);
  const names = [...cps.map((c) => String.fromCodePoint(c)), ...SAME.map(([, typed]) => typed), "B0b", "ДЖ", "Kai_99", "Σσ", "\u03BD\u03B1\u03C2", "İstanbul", "IJssel"];
  const admin = new Pool({ connectionString: DB_URL, max: 1 });
  const run = `fold${process.pid}x${Date.now().toString(36)}`;
  try {
    for (const [what, locale] of [["LOCALE 'C'", "LOCALE 'C'"], ["the default", ""]] as const) {
      const db = `${run}_${locale ? "c" : "d"}`;
      await admin.query(`CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8' ${locale}`);
      const pool = new Pool({ connectionString: DB_URL.replace(/\/[^/?]+(\?|$)/, `/${db}$1`), max: 1 });
      try {
        const { rows: [info] } = await pool.query<{ ctype: string }>(`SELECT datctype AS ctype FROM pg_database WHERE datname = current_database()`);
        if (locale) assert.equal(info!.ctype, "C", "the database was not made with the C locale");
        await pool.query(`CREATE SCHEMA stream`);
        await pool.query(fn);
        const { rows } = await pool.query<{ k: string }>(`SELECT stream.name_fold(x) AS k FROM unnest($1::text[]) WITH ORDINALITY AS t(x, i) ORDER BY i`, [names]);
        assert.equal(rows.length, names.length);
        const differ = names.filter((n, i) => rows[i]!.k !== foldName(n) && !([...n].length === 1 && MAY_DIFFER.has(n.codePointAt(0)!)));
        assert.deepEqual(differ.map((n) => [...n].map((c) => c.codePointAt(0)!.toString(16)).join("+")), [], `${what}: the two folds differ outside the written list`);
      } finally {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${db}`);
      }
    }
  } finally {
    await admin.end();
  }
});
