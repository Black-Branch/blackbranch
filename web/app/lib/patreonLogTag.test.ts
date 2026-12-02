// No log line in either package's Patreon code names a Patreon member or user by its id (the journal
// is kept as long as its size allows and no account erase reaches it): every one goes through the
// shared tag (config/patreon-ids.mjs → memberTag / userTag here, journalMember in stream-api). The
// guard reads the ALARM TEXT — every log and console call in those files — not a list of known lines,
// so a new line that interpolates an id turns this red.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { memberTag, userTag } from "./patreonLogTag.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
// stream-api is another package: `require` it (as donationTts.parity.test.ts does). An `import()` of it is
// resolved by the type check, and the bundle image builds web alone, where that file does not exist.
const require = createRequire(import.meta.url);
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const FILES = [
  "stream-api/patreon-pledges.js", "stream-api/webhooks.js", "stream-api/account-erase.js",
  "web/app/lib/subscriptions/patreon.ts", "web/app/lib/subscriptions/patreonRecords.ts", "web/app/lib/subscriptions/patreonSettings.ts",
  "web/app/lib/patreonApi.ts", "web/app/lib/patreonLink.ts", "web/app/lib/patreonLogTag.ts",
  ...walk(join(ROOT, "web/app/api/billing/patreon")).map((p) => p.slice(ROOT.length + 1)),
].filter((f) => !/\.test\./.test(f));
/** Files that also hold other providers' code: only their Patreon lines (the ones that say so) count. */
const MIXED = new Set(["stream-api/webhooks.js", "stream-api/account-erase.js"]);

/** Every log/console call's full argument text, balanced parentheses (strings and templates skipped). */
function logCalls(src: string): string[] {
  const out: string[] = [];
  const re = /\b(?:log|console|logger)\.(?:log|warn|error|info|debug)\(/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    out.push(src.slice(m.index, i));
  }
  return out;
}
/** Every template literal that is log TEXT — it opens with a `[patreon…]` marker — wherever it is built
 *  (a line builder like patreon-pledges.js `line()` makes the text a log call only prints). */
function logTexts(src: string): string[] {
  return [...src.matchAll(/`\[patreon[^`]*`/g)].map((m) => m[0]);
}
const ID_WORD = /\b(?:member|memberId|memberIds|user|userId|uid|payer|provider_user_id|provider_account_id|external_id|id)\b/;
const TAGGED = /\b(?:memberTag|userTag|journalMember|journalUser)\(/;
/** The interpolations and plain arguments of one call that name an id without the tag. */
function rawIds(call: string): string[] {
  const bad: string[] = [];
  for (const m of call.matchAll(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)) {
    const expr = m[1]!;
    if (ID_WORD.test(expr) && !TAGGED.test(expr) && !/\.length\s*$/.test(expr)) bad.push(expr.trim());
  }
  // printf-style arguments: log.error("… %s …", memberId)
  const args = call.replace(/`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "''");
  for (const a of args.split(",").slice(1)) if (ID_WORD.test(a) && !TAGGED.test(a)) bad.push(a.trim());
  return bad;
}

test("the guard itself: an interpolated or printf member or user id is caught; a tagged one, a count and other words are not", () => {
  assert.deepEqual(rawIds("log.error(`[x] member=${memberId} gave up`)"), ["memberId"]);
  assert.deepEqual(rawIds("log.log(`[x] linked user=${a.userId}`)"), ["a.userId"]);
  assert.deepEqual(rawIds("log.warn(`[x] membership ${id} not read`)"), ["id"]);
  assert.deepEqual(rawIds('log.error("[x] member %s refused", memberId)'), ["memberId)"]);
  assert.deepEqual(rawIds("log.error(`[x] member=${memberTag(memberId)} gave up`)"), []);
  assert.deepEqual(rawIds("log.log(`[x] memberships=${a.memberIds.length}`)"), []);
  assert.deepEqual(rawIds("log.warn(`[x] ${why(e)} after ${MAX_ATTEMPTS} tries`)"), []);
  assert.deepEqual(logTexts("const line = (o) => `[patreon] ${event} member=${memberId} → ${o}`;").flatMap(rawIds), ["memberId"]);
});

test("no Patreon log line in either package names a member or a user by its id", () => {
  let calls = 0;
  const found: string[] = [];
  for (const f of FILES) {
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const c of [...logCalls(src), ...logTexts(src)]) {
      if (MIXED.has(f) && !/patreon/i.test(c)) continue;
      calls++;
      for (const b of rawIds(c)) found.push(`${f}: ${b} in ${c.slice(0, 120)}`);
    }
  }
  assert.ok(calls >= 25, `vacuity: only ${calls} log calls read in the Patreon files`);
  assert.deepEqual(found, [], "a log line names a Patreon id in the clear — pass it through memberTag/userTag (journalMember in stream-api)");
});

test("the tag is the stream-api journal's: the same member, the same tag in both packages", async () => {
  process.env.STREAM_API_SECRET = process.env.STREAM_API_SECRET || "patreon-log-tag-test";
  const { _resetPatreonLogTagKeyForTests } = await import("./patreonLogTag.ts");
  _resetPatreonLogTagKeyForTests();
  const { journalMember } = require("../../../stream-api/patreon-pledges.js") as { journalMember: (m: string) => string };
  assert.match(memberTag("m-1"), /^m:[0-9a-f]{8}$/);
  assert.equal(memberTag("m-1"), journalMember("m-1"));
  assert.match(userTag("4242"), /^u:[0-9a-f]{8}$/);
  assert.notEqual(userTag("4242"), memberTag("4242"));
  assert.equal(memberTag(""), "?");
});

test("no install secret: a tag is never made with a key anyone can compute", async () => {
  const crypto = await import("node:crypto");
  const { PATREON_IDS } = await import("./patreonIds.generated.mjs");
  const emptyKey = PATREON_IDS.key(crypto, "");
  const guessable = PATREON_IDS.memberTag(crypto, emptyKey, "m-1");
  const { _resetPatreonLogTagKeyForTests } = await import("./patreonLogTag.ts");
  const had = process.env.STREAM_API_SECRET;
  delete process.env.STREAM_API_SECRET;
  try {
    _resetPatreonLogTagKeyForTests();
    assert.notEqual(memberTag("m-1"), guessable, "web tagged a member with a key anyone can compute");
    assert.equal(memberTag("m-1"), memberTag("m-1"), "the tag is stable within one process");
    assert.notEqual(userTag("4242"), PATREON_IDS.userTag(crypto, emptyKey, "4242"));
  } finally {
    if (had !== undefined) process.env.STREAM_API_SECRET = had;
    _resetPatreonLogTagKeyForTests();
  }
  const sa = require("../../../stream-api/patreon-pledges.js") as { journalMember: (m: string, env: object) => string };
  assert.notEqual(sa.journalMember("m-1", {}), guessable, "stream-api tagged a member with a key anyone can compute");
});
// vacuity anchor: this file was read to its end.
