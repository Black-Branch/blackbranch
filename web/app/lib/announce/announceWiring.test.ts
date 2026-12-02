// The announcements' wiring, read from the source: the route checks for an admin (and, for a post,
// the same site) before it reads or sends anything; the poll starts with the process; the Doctor
// reads the same facts the page does; the token never leaves the server; and nothing but the
// announcer writes site.announcements.
// Run: node --test app/lib/announce/announceWiring.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../testSource.ts";

function at(src: string, needle: string): number {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `not found: ${needle}`);
  return i;
}
/** The file with comments stripped, after proving the read reached its LAST line. */
function read(rel: string): string {
  const raw = readFileSync(join(process.cwd(), rel), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(src.trimEnd().endsWith(last), `${rel}: the read lost the end of the file (vacuity anchor)`);
  return src;
}

test("the manual announcement's permission check: GET needs an admin, POST an admin on the same site, before anything runs", () => {
  const src = read("app/api/admin/announce/route.ts");
  const get = src.slice(at(src, "export async function GET"), at(src, "export async function POST"));
  assert.ok(at(get, "const admin = await requireAdminResponse();") < at(get, "if (admin instanceof Response) return admin;"));
  assert.ok(at(get, "if (admin instanceof Response) return admin;") < at(get, "announceStatus({"));
  const post = src.slice(at(src, "export async function POST"));
  assert.ok(at(post, "const admin = await requireAdminMutation(req);") < at(post, "if (admin instanceof Response) return admin;"));
  assert.ok(at(post, "if (admin instanceof Response) return admin;") < at(post, "req.json()"));
  assert.ok(at(post, "req.json()") < at(post, "announceAction("));
  assert.match(read("app/lib/instanceAdminServer.ts"), /export async function requireAdminMutation\(req: Request\)[^]*?sameOriginRequest\(req\.headers\)/);
});

test("the poll starts with the process; the Doctor carries the same facts the page judges", () => {
  const inst = read("instrumentation.ts");
  assert.match(inst, /const \{ startAnnouncer \} = await import\("@\/app\/lib\/announce\/announceServer"\);\s*startAnnouncer\(\);/);
  const facts = read("app/lib/doctor/doctorFacts.ts");
  assert.match(facts, /announceFacts\(\)\.catch\(\(\) => null\)[,\]]/);
  assert.match(facts, /^\s+announce,$/m);
  const server = read("app/lib/announce/announceServer.ts");
  assert.match(server, /x\.id === "alerts\.announce"/);
  assert.match(server, /const check = announceVerdict\(facts\);/);
  assert.match(server, /return \{\n    on: s\.on, postAs, roomId: s\.roomId, rooms: sorted, check, recent, ready, everyday,/);
});

test("the token never leaves the server: no view, fact or answer carries it", () => {
  const server = read("app/lib/announce/announceServer.ts");
  // The credentials are read in announceSnapshot.ts only (announceAuthWiring.test.ts); here, every
  // token is one authorize handed out, and the facts and the view carry none.
  assert.ok(!/instanceString\("announce\.(matrixToken|meSession)"\)/.test(server));
  const facts = server.slice(at(server, "export async function announceFacts"), at(server, "function goLiveRefusal"));
  assert.match(facts, /const tokenSet = sn\.mode === "me" \? !!me : sn\.accountTokenSet;/);
  assert.match(facts, /matrix\.check\(s\.roomId, check\.token\)/);
  assert.ok(!/\btoken: |\.\.\.sn\b|\.\.\.check\b/.test(facts), "the facts name whether a token is set, never the token");
  const status = server.slice(at(server, "export async function announceStatus"), at(server, "async function announceJoin"));
  assert.ok(!/\btoken\b/.test(status), "the page's view has no token");
  assert.ok(!/matrixToken|\btoken\b/.test(read("app/features/instance/AnnouncePanel.tsx").replace(/the token never reaches this page/i, "")));
  assert.ok(!/matrixToken|\btoken\b/.test(read("app/features/stream/StreamAnnounce.tsx")), "nor the Stream tab's card");
});

test("nothing but the announcer writes site.announcements; nothing in web writes stream.go_live_events", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === "node_modules" || name.startsWith(".")) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name)) files.push(p);
    }
  };
  walk(join(process.cwd(), "app"));
  assert.ok(files.length > 500 && files.some((f) => f.endsWith("announcer.ts")), `the scan read web/app (${files.length} files)`);
  const writes = (re: RegExp) => files.filter((f) => re.test(stripComments(readFileSync(f, "utf8")))).map((f) => f.slice(process.cwd().length + 1));
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.announcements/), ["app/lib/announce/announcer.ts"]);
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) stream\.go_live_events/), []);
});

test("each everyday control lives in ONE place, the Stream tab's card: no Admin Panel card holds the three keys, nothing else posts an announcement", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) files.push(p);
    }
  };
  walk(join(process.cwd(), "app/features"));
  walk(join(process.cwd(), "app/components"));
  assert.ok(files.length > 200 && files.some((f) => f.endsWith("StreamAnnounce.tsx")), `the scan read the client (${files.length} files)`);
  const having = (re: RegExp) => files.filter((f) => re.test(stripComments(readFileSync(f, "utf8")))).map((f) => f.slice(process.cwd().length + 1)).sort();
  // The writer of the three settings, and the Admin Panel's list of keys no card shows.
  assert.deepEqual(having(/"announce\.(onGoLive|ping|template)"/), ["app/features/instance/adminLayout.ts", "app/features/stream/StreamAnnounce.tsx"]);
  const layout = read("app/features/instance/adminLayout.ts");
  const groups = layout.slice(at(layout, "export const KEY_GROUPS"));
  assert.ok(!/announce\.(onGoLive|ping|template)/.test(groups), "no Admin Panel card shows them");
  const unplaced = layout.slice(at(layout, "export const UNPLACED"), at(layout, "export const KEY_GROUPS"));
  for (const k of ["announce.onGoLive", "announce.ping", "announce.template"]) assert.match(unplaced, new RegExp(`"${k.replace(".", "\\.")}": "edited in the Stream tab's Announcement card`));
  // Posting by hand is the card's, not the setup page's. Task 101: no list of posts anywhere (the
  // card shows only a newest post that was not sent).
  assert.deepEqual(having(/action: "announce"/), ["app/features/stream/StreamAnnounce.tsx"]);
  assert.deepEqual(having(/data-announce-post=/), []);
  assert.deepEqual(having(/data-announce-last-failed/), ["app/features/stream/StreamAnnounce.tsx"]);
  // The setup page keeps Test; the card never offers it.
  assert.match(read("app/features/instance/AnnouncePanel.tsx"), /post\("test", \{ action: "test" \}\)/);
  assert.ok(!/action: "test"/.test(read("app/features/stream/StreamAnnounce.tsx")), "the card has no Test");
});

test("posting as an admin's own account, a SECOND admin can put no words under that name: the press is asked of the one door before anything is queued, and the message, ping and room cannot be changed by them", () => {
  const server = read("app/lib/announce/announceServer.ts");
  const action = server.slice(at(server, "export async function announceAction"));
  const join = at(action, 'if (body.action === "join") return announceJoin(adminId);');
  const press = at(action, 'const c = authorize(await snapshot(), { kind, caller: adminId });\n    if (!c.ok && c.final) return { status: 403, body: { error: c.error } };');
  for (const a of ['if (body.action === "test") {\n    const r = await announcer().test(', 'if (body.action === "announce") {\n    const r = await announcer().announce(']) assert.ok(join < press && press < at(action, a), a);
  // The settings that decide what is said under the name: PUT and DELETE, before the write.
  const route = read("app/api/admin/instance/[key]/route.ts");
  for (const [verb, write] of [["export async function PUT", "await writeInstanceValue(name"], ["export async function DELETE", "await clearInstanceValue(name"]] as const) {
    const fn = route.slice(at(route, verb));
    const check = at(fn, 'const notYours = OWNER_KEYS.has(name) ? await meRefusalFor(admin, "change") : null;');
    assert.ok(at(fn, "const admin = await requireAdminMutation(req);") < check && check < at(fn, "if (notYours) return Response.json({ error: notYours }, { status: 403") && check < at(fn, write), verb);
  }
  // The enrolled person is the server's kept one; the caller is the session's.
  assert.match(read("app/lib/announce/announceSnapshot.ts"), /if \(!id \|\| id\.userId === caller\) return null;/);
});

test("Post as through an edit: leaving Me ends the session before the write, entering Me is refused (PUT and the DELETE that would restore its default)", () => {
  const route = read("app/api/admin/instance/[key]/route.ts");
  for (const [verb, value, write] of [["export async function PUT", "body.value", "await writeInstanceValue(name"], ["export async function DELETE", "undefined", "await clearInstanceValue(name"]] as const) {
    const fn = route.slice(at(route, verb));
    const check = at(fn, `if (name === "announce.as") {\n    const refused = await announceAsEdit(${value}, admin);\n    if (refused) return Response.json(refused.body, { status: refused.status`);
    assert.ok(at(fn, "const admin = await requireAdminMutation(req);") < check && check < at(fn, write), verb);
  }
  const server = read("app/lib/announce/announceServer.ts");
  const edit = server.slice(at(server, "export async function announceAsEdit"));
  assert.ok(at(edit, "const rule = asEditRule(to);\n  if (!rule.ok) return { status: 403") < at(edit, "const r = await me.stop(by);\n  if (!r.ok) return { status: r.status"), "refuse first, then end the session; a failed end refuses the change");
  const use = server.slice(at(server, 'if (body.action === "useMe")'));
  assert.ok(at(use, "const r = await me.enrol(adminId);") < at(use, 'writeInstanceValue("announce.as", "me", adminId)'));
  assert.match(read("app/lib/announce/announcer.ts"), /await deps\.credential\(\{ kind,[^]*?\{ ok: false, error: cred\.error, final: cred\.final \}/);
});

test("changing the account it posts as drops what waits: enrol, Stop, and leaving Me", () => {
  const server = read("app/lib/announce/announceServer.ts");
  const use = server.slice(at(server, 'if (body.action === "useMe")'));
  assert.ok(at(use, "const r = await me.enrol(adminId);") < at(use, "await announcer().dropPending(CHANGED);") && at(use, "await announcer().dropPending(CHANGED);") < at(use, 'writeInstanceValue("announce.as", "me", adminId)'), "enrol, drop, then switch");
  const stop = server.slice(at(server, 'if (body.action === "stopMe")'));
  assert.ok(at(stop, "const r = await me.stop(adminId);") < at(stop, "if (had) await announcer().dropPending(CHANGED);"));
  const edit = server.slice(at(server, "export async function announceAsEdit"));
  assert.ok(at(edit, "const r = await me.stop(by);") < at(edit, "if (wasMe) await announcer().dropPending(CHANGED);"));
});

test("the push skip as Me is THE post only: the announcer's own record of it, or its stored event id — no 'a row is pending' window", () => {
  const server = read("app/lib/announce/announceServer.ts");
  const fn = server.slice(at(server, "export async function isAnnouncementPost"));
  assert.ok(at(fn, "if (announcer().ownPost(e.roomId, e.eventId)) return true;") < at(fn, "WHERE room_id = $1 AND event_id = $2 LIMIT 1"));
  assert.ok(!/next_at|status = 'pending'/.test(fn), "never 'any waiting row'");
});
