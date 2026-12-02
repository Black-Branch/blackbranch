#!/usr/bin/env node
// One migration per number, none missing, and the Doctor's version the highest.
//   node tools/check-migration-numbers.mjs [migrations dir] [--schema-version N]
//
// Two branches can each take the next number; git conflicts only when both files have the SAME name, so
// a v191 beside a v0191, or a v193 merged before the v192 it skipped over, lands silently. install/
// migrate.sh applies every migrate-vN.sql in number order and skips a name that is not one
// (migrate-v191-patreon.sql would never run). So every file named migrate-v… must be exactly
// migrate-v<N>.sql (N without leading zeros), each number once, and no gap: from v2 (schema.sql is v1)
// to the highest — or, where migrations/baseline/schema.sql carries the history up to version B (a
// public tree ships only the files the baseline's readers still need), from the lowest file shipped,
// which must be at most B + 1. config/doctor.mjs SCHEMA_VERSION — what a release says its database is —
// must equal the highest of the files and the baseline. Exit 1 and one line per problem. Run by install/migrate.test.mjs, so CI's
// `install` job (and the public repository's bundle job) holds main to it.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Every problem with these migration file names against the Doctor's version (empty = good). */
export function numberProblems(names, schemaVersion, baseline = null) {
  const p = [];
  const byNumber = new Map();
  for (const f of names) {
    if (!/^migrate-v/i.test(f)) continue;
    const m = /^migrate-v(\d+)\.sql$/i.exec(f);
    if (!m || !/^migrate-v[1-9]\d*\.sql$/.test(f)) p.push(`${f}: not a name the runner applies as written (migrate-v<N>.sql, N without leading zeros)`);
    if (!m) continue;
    const n = Number(m[1]);
    byNumber.set(n, [...(byNumber.get(n) ?? []), f]);
  }
  for (const [n, files] of [...byNumber].sort((a, b) => a[0] - b[0])) if (files.length > 1) p.push(`v${n} is taken by ${files.length} files: ${files.sort().join(", ")}`);
  if (byNumber.size === 0 && baseline === null) return [...p, "no migrate-v<N>.sql at all"];
  const files = [...byNumber.keys()];
  const low = baseline === null ? 2 : Math.min(baseline + 1, ...files);
  const high = Math.max(baseline ?? 0, ...files);
  const missing = [];
  // Below the lowest file shipped, the baseline stands in; from it up, every number has its file.
  const first = files.length ? Math.min(...files) : high + 1;
  for (let n = low; n <= high; n++) if (!byNumber.has(n) && !(baseline !== null && n <= baseline && n < first)) missing.push(`v${n}`);
  const run = baseline === null ? `v2 to v${high}` : `from the baseline's v${baseline} to v${high}`;
  if (missing.length) p.push(`${missing.length > 20 ? `${missing.slice(0, 20).join(", ")} …` : missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing (the numbers run ${run} with no gap)`);
  if (schemaVersion !== high) p.push(`config/doctor.mjs SCHEMA_VERSION is ${schemaVersion}; the highest migration is v${high}`);
  return p;
}

async function main(argv) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const i = argv.indexOf("--schema-version");
  const dir = argv.find((a, j) => !a.startsWith("--") && (i < 0 || j !== i + 1)) ?? path.join(here, "..", "migrations");
  const version = i >= 0 ? Number(argv[i + 1]) : (await import(pathToFileURL(path.join(here, "..", "config", "doctor.mjs")).href)).DOCTOR.SCHEMA_VERSION;
  const names = readdirSync(dir);
  // The baseline's history (its schema_migrations rows), when the tree has one.
  let baseline = null;
  try {
    const rows = [...readFileSync(path.join(dir, "baseline", "schema.sql"), "utf8").matchAll(/^\s*\((\d+), 'baseline'\)/gm)].map((m) => Number(m[1]));
    if (rows.length) baseline = Math.max(...rows);
  } catch { /* no baseline: the chain starts at v2 */ }
  const p = numberProblems(names, version, baseline);
  for (const x of p) console.error(`check-migration-numbers: ${x}`);
  if (p.length) return 1;
  const shipped = names.filter((f) => /^migrate-v\d+\.sql$/.test(f)).map((f) => Number(/\d+/.exec(f)[0]));
  const low = shipped.length ? Math.min(...shipped) : version;
  console.log(`check-migration-numbers: v${low} to v${version}, one file each${baseline !== null ? ` (the baseline holds v${baseline})` : ""}, and the Doctor's SCHEMA_VERSION is v${version}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exit(await main(process.argv.slice(2)));
