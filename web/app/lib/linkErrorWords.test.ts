// The words a person reads when linking an account fails (task 113c): every code a link callback sends
// back to "/?error=<code>&platform=<p>" has its own sentence, in American spelling, and a code this list
// does not know is never shown as words. Before: the banner printed the code with its underscores turned
// into spaces ("Could not link account: cancelled."), which the spelling gate cannot see, and printed
// whatever a crafted link put in ?error=.
//
// Run: node --test --experimental-strip-types app/lib/linkErrorWords.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkErrorWords, LINK_ERROR_CODES } from "./linkErrorWords.ts";
import { stripComments } from "./testSource.ts";
import { findWords } from "../../scripts/check-spelling.mjs";

const read = (...p: string[]) => stripComments(readFileSync(join(process.cwd(), ...p), "utf8"));

/** The codes one callback's source sends, and how many of its `errRedirect(` calls and `?error=`
 *  redirects this could NOT read as a literal (a code held in a variable): those must be none. */
function callbackCodes(src: string): { codes: string[]; unread: number } {
  const codes: string[] = [];
  for (const m of src.matchAll(/errRedirect\((?:platform, )?"([a-z_]+)"\)/g)) codes.push(m[1] ?? "");
  const literalErrors = [...src.matchAll(/\?error=([a-z_]+)&/g)].map((m) => m[1] ?? "");
  codes.push(...literalErrors);
  const defs = (src.match(/function errRedirect\(/g) ?? []).length;
  const calls = (src.match(/errRedirect\(/g) ?? []).length - defs;
  // The definition's own `?error=${reason}` is the one redirect every call goes through.
  const redirects = (src.match(/\?error=/g) ?? []).length - defs;
  return { codes, unread: (calls - (codes.length - literalErrors.length)) + (redirects - literalErrors.length) };
}

/** Every code the three link callbacks can send back. */
function sentCodes(): string[] {
  const codes = new Set<string>();
  for (const f of [["app", "api", "auth", "link", "[platform]", "callback", "route.ts"], ["app", "api", "auth", "link", "streamplace", "callback", "route.ts"]]) {
    const r = callbackCodes(read(...f));
    assert.equal(r.unread, 0, `${f.join("/")}: a redirect whose code is not a literal, so its words cannot be checked`);
    for (const c of r.codes) codes.add(c);
  }
  // Patreon's: its FinishResult, every member but "linked" (redirectFor sends the rest as ?error=).
  const patreon = read("app", "lib", "patreonLink.ts");
  const union = /export type FinishResult =([^;]+);/.exec(patreon)?.[1] ?? "";
  for (const m of union.matchAll(/"([a-z_]+)"/g)) if (m[1] !== "linked") codes.add(m[1] ?? "");
  assert.match(patreon, /`\$\{origin\}\/\?error=\$\{r\}&platform=patreon`/, "Patreon's redirect sends a FinishResult, typed");
  return [...codes].sort();
}

test("the code reader sees a code held in a variable as unread", () => {
  const def = 'function errRedirect(platform: string, reason: string) {\n  return r(`${S}?error=${reason}&platform=${platform}`);\n}\n';
  assert.equal(callbackCodes(`${def}errRedirect(platform, "a_b");\nr(\`${"$"}{S}?error=cancelled&p\`);`).unread, 0);
  assert.equal(callbackCodes(`${def}errRedirect(platform, "a_b");\nerrRedirect(platform, why);`).unread, 1);
  assert.equal(callbackCodes(`${def}r(\`${"$"}{S}?error=${"$"}{why}&p\`);`).unread, 1);
});

test("a canceled link says so in American spelling", () => {
  assert.equal(linkErrorWords("cancelled", "twitch"), "Could not link account: canceled.");
  assert.equal(linkErrorWords("cancelled", "patreon"), "Could not link account: canceled.");
});

test("every code a link callback sends has its own sentence, and none has a British word", () => {
  const codes = sentCodes();
  assert.ok(codes.length >= 20 && codes.includes("cancelled") && codes.includes("busy_try_again") && codes.includes("atproto_callback_failed"),
    `the callbacks' codes were found (${codes.join(", ")})`);
  const missing = codes.filter((c) => !LINK_ERROR_CODES.includes(c));
  assert.deepEqual(missing, [], "a code the callbacks send with no sentence here");
  const unknown = linkErrorWords("no_such_code", "twitch");
  for (const c of codes) {
    for (const p of ["twitch", "youtube", "kick", "streamplace", "patreon", "discord"]) {
      const w = linkErrorWords(c, p);
      assert.notEqual(w, unknown, `${c} on ${p} falls through to the unknown sentence`);
      assert.doesNotMatch(w, /_/, `${c} on ${p} shows a code: ${w}`);
      assert.deepEqual(findWords(w), [], `${c} on ${p}: British spelling in "${w}"`);
    }
  }
});

test("a code the list does not know is never shown, and neither is a platform it does not know", () => {
  const w = linkErrorWords("Call_this_number_now", "twitch");
  assert.equal(w, "Could not link account. Try again.");
  assert.doesNotMatch(linkErrorWords("token_exchange_failed", "Call this number"), /Call this number/);
  assert.match(linkErrorWords("token_exchange_failed", "twitch"), /Twitch/);
  assert.equal(linkErrorWords("__proto__", "twitch"), w);
  assert.equal(linkErrorWords("toString", "twitch"), w);
});

test("the banner takes its words from this list: no code is turned into words in the panel", () => {
  const src = read("app", "components", "AccountLinkPanel.tsx");
  assert.doesNotMatch(src, /errorParam\.replace\(/);
  assert.match(src, /msg: linkErrorWords\(errorParam, searchParams\.get\("platform"\) \?\? ""\)/);
  // Vacuity anchor: the panel's tail is where it always was.
  const raw = readFileSync(join(process.cwd(), "app", "components", "AccountLinkPanel.tsx"), "utf8");
  assert.match(raw.slice(-80), /\)\s*;\s*\}\s*$/);
});
