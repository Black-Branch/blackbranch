// The announcements' token has ONE door, read from the source: only announceSnapshot.ts reads the
// two credential settings and parses the kept session; it seals them into a snapshot; only
// announceAuth.ts `authorize` reads a token back out; and every caller (the queued post and its
// retries, Join, Test and a post by hand before they are queued, the Doctor's check, the room
// picker) asks `authorize`. Each read is anchored on the END of its file (ENGINEERING-STANDARD §3:
// the negative assertions here would pass over a short read). The same line is an eslint rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../testSource.ts";

const ROOT = process.cwd();
/** The file with comments stripped, after proving the read reached its LAST line. */
function read(rel: string): string {
  const raw = readFileSync(join(ROOT, rel), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(last && src.trimEnd().endsWith(last), `vacuity: the read of ${rel} reached its last line`);
  return src;
}
function at(src: string, needle: string): number {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `not found: ${needle}`);
  return i;
}
const sources: string[] = [];
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name) && !/\.generated\./.test(name)) sources.push(relative(ROOT, p));
  }
})(join(ROOT, "app"));

test("only announceSnapshot.ts reads the credentials or parses the kept session", () => {
  assert.ok(sources.length > 500, `vacuity: the scan read ${sources.length} files`);
  const readers = /\binstance(String|Resolve|Bool|List)\(\s*"announce\.(meSession|matrixToken)"/;
  const reads = sources.filter((f) => readers.test(stripComments(readFileSync(join(ROOT, f), "utf8"))));
  assert.deepEqual(reads, ["app/lib/announce/announceSnapshot.ts"]);
  const parses = sources.filter((f) => /\bparseMeSession\(/.test(stripComments(readFileSync(join(ROOT, f), "utf8"))) && f !== "app/lib/announce/announceMe.ts");
  assert.deepEqual(parses, ["app/lib/announce/announceSnapshot.ts"]);
  // announceMe.ts defines the parser and never calls it on a setting.
  assert.ok(!/instanceString/.test(read("app/lib/announce/announceMe.ts")));
});

test("Post as is read ONE way (announceMode), so an unset choice with a typed account is that account everywhere", () => {
  const readsAs = /\binstance(String|Resolve|Bool|List)\(\s*"announce\.as"/;
  assert.deepEqual(sources.filter((f) => readsAs.test(stripComments(readFileSync(join(ROOT, f), "utf8")))), ["app/lib/announce/announceMode.ts"]);
  assert.match(read("app/lib/announce/announceMode.ts"), /return resolvePostingMode\(stored, instanceIsSet\("announce\.accountId"\) \|\| instanceIsSet\("announce\.matrixToken"\)\);/);
  for (const f of ["app/lib/announce/announceSnapshot.ts", "app/lib/announce/announceServer.ts", "app/lib/community/desiredServer.ts"]) assert.match(read(f), /announceMode\(\)/, f);
});

test("the snapshot module hands the token to makeSnapshot and nowhere else; it exports no token", () => {
  const src = read("app/lib/announce/announceSnapshot.ts");
  assert.equal(src.match(/\btoken\b/g)?.length, 1, "one mention: the sealed tokens");
  assert.match(src, /\}, \{ me: k\?\.token \?\? null, account \}\);/);
  const exported = [...src.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(exported, ["keptIdentity", "meRefusalFor", "siteOwnDevices", "snapshot"]);
  assert.match(src, /export function keptIdentity\(\): Identity \| null \{\n  const k = kept\(\);\n  return k \? \{ userId: k\.userId, sessionId: k\.sessionId, deviceId: k\.deviceId, since: k\.since \} : null;/);
});

test("only authorize reads a token out of a snapshot; the store is not exported", () => {
  const src = read("app/lib/announce/announceAuth.ts");
  assert.match(src, /^const SECRETS = new WeakMap/m);
  assert.ok(!/export[^;\n]*SECRETS/.test(src), "SECRETS is never exported");
  assert.equal(src.match(/SECRETS\.get\(/g)?.length, 1);
  const auth = at(src, "export function authorize(");
  assert.ok(at(src, "SECRETS.get(") > auth, "the one read is inside authorize");
  assert.ok(!/\bfetch\b|\binstance(String|Resolve)\b|from "@\/lib\/db"/.test(src), "pure: no settings, no database, no requests");
});

test("every caller asks authorize: the queued post (every try), Join, a press before it is queued, the Doctor's check, the room picker", () => {
  const server = read("app/lib/announce/announceServer.ts");
  assert.ok(!/SECRETS|parseMeSession|makeSnapshot/.test(server), "no other way to a token");
  // The queued post: the platforms read, then one snapshot, and the words made by authorize.
  assert.match(server, /const facts = compose && row\.kind === "golive" \? await goLiveFacts\(\) : undefined;\n  const r = authorize\(await snapshot\(\), \{ kind: row\.kind, row, compose: facts \}\);\n  return r\.ok \? \{ ok: true as const, token: r\.token, text: r\.text \}/);
  assert.match(server, /const c = authorize\(sn, \{ kind: "join", caller \}\);\n  if \(!c\.ok\) return \{ status: 403/);
  assert.match(server, /const c = authorize\(await snapshot\(\), \{ kind, caller: adminId \}\);\n    if \(!c\.ok && c\.final\) return \{ status: 403/);
  assert.match(server, /const check = authorize\(sn, \{ kind: "check" \}\);\n  if \(!s\.on \|\| !s\.roomId \|\| !check\.ok\) return base;/);
  assert.match(server, /const c = authorize\(sn, \{ kind: "check" \}\);\n  if \(!c\.ok\) return rooms;/);
  // Each token the module uses is one authorize handed out.
  const uses = [...server.matchAll(/(\w+)\.token\b/g)].map((m) => m[1]).sort();
  assert.deepEqual(uses, ["c", "c", "check", "r"]);
  // The queue asks at every try, with the row.
  assert.match(read("app/lib/announce/announcer.ts"), /await deps\.credential\(\{ kind, createdBy:/);
});

test("a go-live post's WORDS have the same one door: made only inside authorize, from its snapshot — the queue never renders, never reads the settings or the platforms itself", () => {
  const queue = read("app/lib/announce/announcer.ts");
  assert.ok(!/renderTemplate|goLiveFacts|previewFacts|\.template\b|instance(String|Resolve|Bool)/.test(queue), "the queue makes no words of its own");
  // The words stored are the credential's, and only when it was asked for them.
  assert.ok(at(queue, "const compose = body === null;") < at(queue, "await deps.credential({ kind, createdBy:"));
  assert.ok(at(queue, "await deps.credential({ kind, createdBy:") < at(queue, "UPDATE site.announcements SET body = $2 WHERE id = $1 AND body IS NULL`, [row.id, cred.text]"));
  const auth = read("app/lib/announce/announceAuth.ts");
  assert.equal(auth.match(/renderTemplate\(/g)?.length, 1, "one render, in composed()");
  assert.match(auth, /renderTemplate\(s\.template, wordsFor\(\{ enrolled, streamer: s\.streamer, titleSets: s\.titleSets, facts: a\.compose \}\)\.facts\)/);
  assert.match(auth, /return \{ ok: true, token: secrets\.me, userId: me\.userId, \.\.\.composed\(s, a, me\.userId\) \};/);
  // Across the site, only authorize renders a post's template; the preview renders the server's shaped facts.
  const renders = sources.filter((f) => /\brenderTemplate\(/.test(stripComments(readFileSync(join(ROOT, f), "utf8")))).sort();
  assert.deepEqual(renders, ["app/features/stream/StreamAnnounce.tsx", "app/lib/announce/announceAuth.ts", "app/lib/announce/announceText.ts"]);
  // The snapshot reads the settings with their authors in ONE row each (announceHeld.ts).
  const held = read("app/lib/announce/announceHeld.ts");
  assert.match(held, /SELECT key, value, updated_by FROM site\.instance_config WHERE key = ANY\(\$1::text\[\]\)/);
  assert.match(read("app/lib/announce/announceSnapshot.ts"), /readHeld\(heldQuery, process\.env, \{ titles: !!k \}\)/);
});
