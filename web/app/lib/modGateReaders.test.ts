// "Is this viewer a moderator?" has ONE answer on the server: the mod gate (modRole.ts), which says
// no to a banned or timed-out mod (security read S8c). Chat history and the encrypted-line reader
// showed a timed-out mod the deleted lines; poll start, poll end and slow mode let them act as a
// mod — because each route read `is_mod || is_admin` from site.users itself.
// The helper is run below; the scan holds every server file in app/ to it, so a new route that
// reads the role flags directly fails here.
// Run: env -u DATABASE_URL node --test app/lib/modGateReaders.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { actsAsModerator, type RoleQuery } from "./modRole.ts";
import { stripComments } from "./testSource.ts";

const row = (r: Record<string, unknown> | null): RoleQuery => async () => ({ rows: r ? [r] : [] });

test("actsAsModerator: a mod yes, a timed-out or banned mod no, an admin yes even while banned", async () => {
  assert.equal(await actsAsModerator(row({ is_mod: true, is_admin: false, banned: false }), "@m:x"), true);
  assert.equal(await actsAsModerator(row({ is_mod: true, is_admin: false, banned: true }), "@m:x"), false);
  assert.equal(await actsAsModerator(row({ is_mod: false, is_admin: true, banned: true }), "@a:x"), true);
  assert.equal(await actsAsModerator(row({ is_mod: false, is_admin: false, banned: false }), "@v:x"), false);
  assert.equal(await actsAsModerator(row(null), "@nobody:x"), false);
  assert.equal(await actsAsModerator(async () => { throw new Error("db down"); }, "@m:x"), false, "a failed read must not grant");
});

const APP = new URL("..", import.meta.url).pathname;
function serverFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules") continue;
    if (statSync(p).isDirectory()) serverFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** The role flags combined into a privilege by hand: `x.is_mod || x.is_admin`, `!x.is_mod && !x.is_admin`. */
const BY_HAND = /\bis_mod\b[^;\n]{0,40}(\|\||&&)[^;\n]{0,40}\bis_admin\b|\bis_admin\b[^;\n]{0,40}(\|\||&&)[^;\n]{0,40}\bis_mod\b/;

/** Exempt, with the reason. Nothing else may read the flags this way. */
const EXEMPT: Record<string, string> = {
  // The sender's own role sets their length limit and lets them past sub-only chat; the ban check
  // refuses a banned or timed-out sender before either has any effect.
  "api/chat/send/route.ts": "the ban check runs first",
};

const NAMED = ["api/chat/history/route.ts", "api/chat/decrypt/[id]/route.ts", "api/poll/start/route.ts", "api/poll/end/route.ts", "api/mod/slowmode/route.ts"];

test("no server file decides 'moderator' from is_mod/is_admin by hand", () => {
  const files = serverFiles(APP);
  const rel = files.map((f) => relative(APP, f));
  // The scan read the tree, and the five routes the read named are in it.
  assert.ok(files.length > 300, `the scan read only ${files.length} files`);
  for (const n of NAMED) assert.ok(rel.includes(n), `${n} was not scanned`);
  const offenders: string[] = [];
  for (const f of files) {
    const r = relative(APP, f);
    if (r in EXEMPT) continue;
    const raw = readFileSync(f, "utf8");
    if (/^\s*["']use client["']/.test(raw)) continue; // the client asks /api/me, which asks the gate
    if (BY_HAND.test(stripComments(raw))) offenders.push(r);
  }
  assert.deepEqual(offenders, [], "these read the role flags directly — use isModerator / requireMod (modRole.ts)");
});

test("the exemption still holds: chat/send's ban check comes before its role checks", () => {
  const src = stripComments(readFileSync(join(APP, "api/chat/send/route.ts"), "utf8"));
  assert.ok(BY_HAND.test(src), "chat/send no longer reads the flags — drop its exemption");
  const ban = src.indexOf(`return Response.json({ error: "banned"`);
  const subOnly = src.indexOf("!u?.is_mod && !u?.is_admin");
  assert.ok(ban > 0 && subOnly > ban, "the sub-only role check moved ahead of the ban check");
});

test("END anchor: each named route was read to its last line", () => {
  for (const n of NAMED) assert.match(readFileSync(join(APP, n), "utf8"), /\n\}\n?$/, `${n} not read to its end`);
});
