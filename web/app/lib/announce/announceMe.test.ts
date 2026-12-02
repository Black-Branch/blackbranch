// "Post as me" against a fake account server (MAS admin API, the shape measured on MAS 1.26) and a
// fake homeserver: who is enrolled (only the caller), what is minted (its own device, no expiry, the
// site's name on it), that an earlier session is ENDED before a new one exists (a repeated press,
// a crash between mint and keep, another admin's), that Stop ends it at MAS before forgetting it,
// and the credential a post goes out with. announceMe.hs.test.ts runs it against the real pair.
import test from "node:test";
import assert from "node:assert/strict";
import { createAnnounceMe, parseMeSession, serializeMeSession, resolvePostingMode, ANNOUNCE_DEVICE_PREFIX, type MeSession } from "./announceMe.ts";
import type { MasAdmin } from "../matrixMasAdmin.ts";

const SERVER = "site.test";
const ADMIN_BASE = "http://mas.test/api/admin/v1";
const HS = "http://hs.test";

type Ps = { id: string; actor: string; scope: string; name: string; token: string; revoked: boolean; expires: unknown };

/** A world: MAS users + personal sessions, a homeserver that knows the live tokens, a kept setting. */
function world(o: { tokenCode?: string; revokeFails?: boolean; writeFails?: boolean; listFails?: boolean; otherDevice?: boolean } = {}) {
  const users: Record<string, { id: string; deactivated?: boolean }> = { ana: { id: "01ANA" }, bo: { id: "01BO" } };
  const ps: Ps[] = [];
  const devices: Record<string, string> = {};
  const calls: string[] = [];
  let kept: string | null = null;
  let n = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    const bearer = String((init?.headers as Record<string, string>)?.Authorization ?? "").replace("Bearer ", "");
    if (url.origin === "http://mas.test") {
      assert.equal(bearer, "admintok", "every admin call carries the admin token");
      const p = url.pathname.replace("/api/admin/v1", "");
      let m = /^\/users\/by-username\/(.+)$/.exec(p);
      if (m) { const u = users[decodeURIComponent(m[1]!)]; return u ? Response.json({ data: { id: u.id, attributes: { deactivated_at: u.deactivated ? "x" : null } } }) : new Response("{}", { status: 404 }); }
      if (p === "/personal-sessions" && method === "GET") {
        if (o.listFails) return new Response("{}", { status: 500 });
        const actor = url.searchParams.get("filter[actor_user]");
        assert.equal(url.searchParams.get("filter[status]"), "active");
        return Response.json({ data: ps.filter((s) => s.actor === actor && !s.revoked).map((s) => ({ type: "personal-session", id: s.id, attributes: { scope: s.scope, human_name: s.name } })) });
      }
      if (p === "/personal-sessions" && method === "POST") {
        const b = JSON.parse(String(init!.body)) as { actor_user_id: string; human_name: string; scope: string; expires_in?: unknown };
        const s: Ps = { id: `01PS${++n}`, actor: b.actor_user_id, scope: b.scope, name: b.human_name, token: `mpt_${n}`, revoked: false, expires: b.expires_in };
        ps.push(s);
        return Response.json({ data: { id: s.id, attributes: { access_token: s.token, scope: s.scope } } }, { status: 201 });
      }
      m = /^\/personal-sessions\/([^/]+)\/revoke$/.exec(p);
      if (m) {
        if (o.revokeFails) return new Response("{}", { status: 500 });
        const s = ps.find((x) => x.id === m![1]);
        if (!s) return new Response("{}", { status: 404 });
        if (s.revoked) return new Response("{}", { status: 409 });
        s.revoked = true;
        return Response.json({ data: { id: s.id } });
      }
      return new Response("{}", { status: 404 });
    }
    // The homeserver: a live personal session's token is that account, on its device.
    const s = ps.find((x) => x.token === bearer && !x.revoked);
    if (!s) return Response.json({ errcode: "M_UNKNOWN_TOKEN" }, { status: 401 });
    const user = Object.entries(users).find(([, u]) => u.id === s.actor)![0];
    const device = s.scope.split(" ").find((x) => x.startsWith("urn:matrix:client:device:"))!.slice("urn:matrix:client:device:".length);
    if (url.pathname === "/_matrix/client/v3/account/whoami") return Response.json({ user_id: `@${user}:${SERVER}`, device_id: o.otherDevice ? "SOMEBROWSER" : device });
    const dm = /^\/_matrix\/client\/v3\/devices\/(.+)$/.exec(url.pathname);
    if (dm && method === "PUT") { devices[decodeURIComponent(dm[1]!)] = (JSON.parse(String(init!.body)) as { display_name: string }).display_name; return Response.json({}); }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const admin: MasAdmin = { base: ADMIN_BASE, fetch: fetchImpl, token: async () => (o.tokenCode ? { ok: false, code: o.tokenCode } : { ok: true, token: "admintok" }) };
  const me = createAnnounceMe({
    admin, fetch: fetchImpl, homeserver: () => HS, serverName: () => SERVER, siteName: () => "Casey's place",
    read: () => parseMeSession(kept),
    write: async (m) => { if (o.writeFails) return false; kept = m ? serializeMeSession(m) : null; return true; },
    now: () => Date.parse("2026-11-10T12:00:00Z"), log: { log() {}, warn() {} },
  });
  const active = (actor: string) => ps.filter((s) => s.actor === actor && !s.revoked);
  return { me, ps, devices, calls, users, active, kept: () => parseMeSession(kept), setKept: (v: string | null) => { kept = v; } };
}

test("Use my account: one session of the CALLER's account, its own announcements device, no expiry, the site's name on it", async () => {
  const w = world();
  const r = await w.me.enrol(`@ana:${SERVER}`);
  assert.deepEqual(r, { ok: true, userId: `@ana:${SERVER}`, since: "2026-11-10T12:00:00.000Z" });
  assert.equal(w.ps.length, 1);
  const s = w.ps[0]!;
  assert.equal(s.actor, "01ANA");
  assert.equal(s.name, "Announcements (Casey's place)");
  assert.equal(s.expires, undefined, "a lasting session: no expiry");
  const [api, dev, ...rest] = s.scope.split(" ");
  assert.equal(api, "urn:matrix:client:api:*");
  assert.match(dev!, new RegExp(`^urn:matrix:client:device:${ANNOUNCE_DEVICE_PREFIX}[A-Z]{10}$`), "a device of its own, never a browser's");
  assert.deepEqual(rest, []);
  const kept = w.kept()!;
  assert.deepEqual([kept.userId, kept.sessionId, kept.token, kept.deviceId], [`@ana:${SERVER}`, s.id, s.token, dev!.slice("urn:matrix:client:device:".length)]);
  assert.equal(w.devices[kept.deviceId], "Announcements (Casey's place)", "named in the devices list");
  assert.ok(!JSON.stringify(r).includes(s.token), "the answer never carries the token");
});

test("RETRY: pressing Use my account again ends the earlier session at MAS first — one active session, the new one kept", async () => {
  const w = world();
  await w.me.enrol(`@ana:${SERVER}`);
  const first = w.kept()!;
  await w.me.enrol(`@ana:${SERVER}`);
  const second = w.kept()!;
  assert.notEqual(second.sessionId, first.sessionId);
  assert.deepEqual(w.active("01ANA").map((s) => s.id), [second.sessionId], "exactly one announcements session at MAS");
  assert.ok(w.calls.indexOf(`POST /api/admin/v1/personal-sessions/${first.sessionId}/revoke`) < w.calls.lastIndexOf("POST /api/admin/v1/personal-sessions"), "ended BEFORE the new one is made");
});

test("a session minted but never kept (the site died, or the write failed) is ended: on the spot, and by the next press's sweep", async () => {
  const w = world({ writeFails: true });
  const r = await w.me.enrol(`@ana:${SERVER}`);
  assert.equal(r.ok, false);
  assert.equal(w.active("01ANA").length, 0, "the unkept one is ended at once");
  // A leftover from a process that died between mint and keep: an announcements device, not kept.
  const w2 = world();
  w2.ps.push({ id: "01LEFT", actor: "01ANA", scope: `urn:matrix:client:api:* urn:matrix:client:device:${ANNOUNCE_DEVICE_PREFIX}OLDOLDOLDO`, name: "Announcements (Casey's place)", token: "mpt_left", revoked: false, expires: undefined });
  // …and a session of the same account that is NOT the site's announcements one: left alone.
  w2.ps.push({ id: "01OTHER", actor: "01ANA", scope: "urn:matrix:client:api:* urn:matrix:client:device:PHONE", name: "a tool", token: "mpt_other", revoked: false, expires: undefined });
  await w2.me.enrol(`@ana:${SERVER}`);
  assert.deepEqual(w2.active("01ANA").map((s) => s.id).sort(), ["01OTHER", w2.kept()!.sessionId].sort());
});

test("another admin pressing Use my account ends the first admin's session; nothing ever names another person", async () => {
  const w = world();
  await w.me.enrol(`@ana:${SERVER}`);
  const ana = w.kept()!;
  await w.me.enrol(`@bo:${SERVER}`);
  assert.equal(w.active("01ANA").length, 0, "Ana's session is ended, not orphaned");
  assert.equal(w.kept()!.userId, `@bo:${SERVER}`);
  assert.ok(w.ps.find((s) => s.id === ana.sessionId)!.revoked);
});

test("an earlier session that cannot be ended: no new one is made, the kept one stays", async () => {
  const w = world();
  await w.me.enrol(`@ana:${SERVER}`);
  const first = w.kept()!;
  const failing = world({ revokeFails: true });
  failing.ps.push(...w.ps); failing.setKept(serializeMeSession(first));
  const r = await failing.me.enrol(`@ana:${SERVER}`);
  assert.equal(r.ok, false);
  assert.equal(failing.ps.length, 1, "nothing minted");
  assert.equal(failing.kept()!.sessionId, first.sessionId);
  const listFails = world({ listFails: true });
  assert.equal((await listFails.me.enrol(`@ana:${SERVER}`)).ok, false);
  assert.equal(listFails.ps.length, 0);
});

test("MAS does not let the site manage sessions (not_allowed): one plain line, nothing written; an outside account or a deactivated one: refused", async () => {
  const w = world({ tokenCode: "not_allowed" });
  const r = await w.me.enrol(`@ana:${SERVER}`);
  assert.ok(!r.ok && r.status === 409 && /does not let the site manage sessions/.test(r.error) && /A separate account/.test(r.error), JSON.stringify(r));
  assert.equal(w.kept(), null);
  assert.equal(await w.me.available(), "not_allowed");
  const o = world();
  const out = await o.me.enrol("@ana:elsewhere.test");
  assert.ok(!out.ok && /another server/.test(out.error));
  assert.equal(o.ps.length, 0);
  o.users.ana!.deactivated = true;
  assert.equal((await o.me.enrol(`@ana:${SERVER}`)).ok, false);
  assert.equal(o.ps.length, 0);
});

test("Stop using my account: ENDED at MAS (the token dies), then forgotten; MAS unreachable keeps it to try again", async () => {
  const w = world();
  await w.me.enrol(`@ana:${SERVER}`);
  const kept = w.kept()!;
  const failing = world({ revokeFails: true });
  failing.ps.push(...w.ps); failing.setKept(serializeMeSession(kept));
  assert.equal((await failing.me.stop("@ana:site.test")).ok, false);
  assert.equal(failing.kept()!.sessionId, kept.sessionId, "kept: never forgotten while it still works");
  assert.deepEqual(await w.me.stop("@ana:site.test"), { ok: true });
  assert.ok(w.ps[0]!.revoked, "ended at MAS, not just forgotten");
  assert.equal(w.kept(), null);
  // Already ended elsewhere (409) counts as ended; nothing kept is nothing to do.
  w.setKept(serializeMeSession(kept));
  assert.deepEqual(await w.me.stop("@ana:site.test"), { ok: true });
  assert.deepEqual(await w.me.stop("@ana:site.test"), { ok: true });
});

test("the kept setting: one JSON line, anything else is no session; the token is not its last characters", () => {
  const m: MeSession = { v: 1, userId: "@a:s", sessionId: "01S", deviceId: "BBANNOUNCEX", since: "2026-11-10T12:00:00.000Z", token: "mpt_secret" };
  const s = serializeMeSession(m);
  assert.deepEqual(parseMeSession(s), m);
  assert.ok(!s.slice(-8).includes("secret"), "the '…abcd' of a stored secret is never the token's");
  for (const bad of [null, "", "x", "{}", JSON.stringify({ ...m, v: 2 }), JSON.stringify({ ...m, token: "" })]) assert.equal(parseMeSession(bad), null, String(bad));
  // Stored (or a server variable) wins; unset + a typed separate account = a site from before the
  // choice existed, which keeps posting through that account; unset and nothing typed = me.
  for (const typed of [false, true]) {
    assert.equal(resolvePostingMode("account", typed), "account");
    assert.equal(resolvePostingMode("me", typed), "me");
  }
  for (const v of [null, undefined, "", "other"]) {
    assert.equal(resolvePostingMode(v, false), "me", String(v));
    assert.equal(resolvePostingMode(v, true), "account", `${String(v)} + a typed account`);
  }
});

test("a minted session the homeserver does not see as the caller on its own device is ended, never kept", async () => {
  const w = world({ otherDevice: true });
  const r = await w.me.enrol(`@ana:${SERVER}`);
  assert.equal(r.ok, false);
  assert.equal(w.kept(), null);
  assert.equal(w.active("01ANA").length, 0);
});

test("words under a person's own account are only theirs: a second admin is refused posting, Test, Join and changing the message, ping or room; the owner, a separate account and nobody enrolled are not", async () => {
  const { meRefusal, OWNER_KEYS } = await import("./announceMe.ts");
  const kept = "@ana:site.test";
  const post = meRefusal({ mode: "me", keptUserId: kept, name: "Ana", caller: "@bo:site.test", act: "post" });
  assert.equal(post, "Announcements post as Ana. Only Ana can post one by hand; choose A separate account to share this.");
  assert.match(meRefusal({ mode: "me", keptUserId: kept, name: null, caller: "@bo:site.test", act: "change" })!, /^Announcements post as @ana:site\.test\. Only @ana:site\.test can change the go-live message, the ping or the room/);
  for (const act of ["post", "change"] as const) {
    assert.equal(meRefusal({ mode: "me", keptUserId: kept, name: "Ana", caller: kept, act }), null, `the owner: ${act}`);
    assert.equal(meRefusal({ mode: "account", keptUserId: kept, name: "Ana", caller: "@bo:site.test", act }), null, `a separate account is everyone's: ${act}`);
    assert.equal(meRefusal({ mode: "me", keptUserId: null, name: null, caller: "@bo:site.test", act }), null, `nobody enrolled: ${act}`);
  }
  assert.deepEqual([...OWNER_KEYS].sort(), ["announce.ping", "announce.roomId", "announce.template"]);
});

test("TOGGLE AND BACK: a second admin cannot leave Me, edit the message or ping, and come back to post their words as the owner", async () => {
  const { asEditRule, notTheirs } = await import("./announceMe.ts");
  const OWNER = "@ana:site.test", OTHER = "@bo:site.test";
  // 1. Leaving Me through an edit ends the owner's session first (the route stops it at MAS).
  assert.deepEqual(asEditRule("account"), { ok: true, endSession: true });
  // 2. Coming back through an edit — or by clearing the key, whose default is Me — is refused.
  for (const to of ["me", undefined, null, "", "other"]) assert.equal(asEditRule(to).ok, false, String(to));
  // 3. Whatever path wrote them, at post time the settings in force must be the owner's or untouched.
  const rows = [{ key: "announce.template", updatedBy: OTHER }, { key: "announce.ping", updatedBy: OWNER }, { key: "announce.roomId", updatedBy: OWNER }];
  const golive = notTheirs({ keptUserId: OWNER, who: "Ana", kind: "golive", rows, envKeys: [] });
  assert.equal(golive, "the go-live message was last set by someone other than Ana, so the site does not post it as them: Ana saves it again, or choose A separate account");
  assert.equal(notTheirs({ keptUserId: OWNER, who: "Ana", kind: "manual", rows, envKeys: [] }), null, "a post by hand is the owner's own words: only the room matters");
  assert.match(notTheirs({ keptUserId: OWNER, who: "Ana", kind: "test", rows: [{ key: "announce.roomId", updatedBy: OTHER }], envKeys: [] })!, /^the room was last set by someone other than Ana/);
  assert.match(notTheirs({ keptUserId: OWNER, who: "Ana", kind: "golive", rows: [...rows.slice(1), { key: "announce.template", updatedBy: "blackbranch" }], envKeys: ["announce.ping"] })!, /^the go-live message and the ping were last set/, "the host and a server variable are not the owner either");
  assert.equal(notTheirs({ keptUserId: OWNER, who: "Ana", kind: "golive", rows: [], envKeys: [] }), null, "untouched defaults post");
  assert.equal(notTheirs({ keptUserId: OWNER, who: "Ana", kind: "golive", rows: rows.map((r) => ({ ...r, updatedBy: OWNER })), envKeys: [] }), null, "saved again by the owner: posts");
});

test("the row's own check as Me: maker, time, room, ping", async () => {
  const { rowRefusal } = await import("./announceMe.ts");
  const base = { keptUserId: "@ana:s", keptSince: "2026-11-10T12:00:00.000Z", who: "Ana", roomSetting: "!r", pingSetting: true };
  const row = (o: Partial<import("./announceMe.ts").PostRow>) => ({ kind: "manual" as const, createdBy: "@ana:s", createdAt: "2026-11-10T13:00:00.000Z", roomId: "!r", ping: false, ...o });
  assert.equal(rowRefusal({ ...base, row: row({}) }), null);
  assert.match(rowRefusal({ ...base, row: row({ createdBy: "@bo:s" }) })!, /made by someone other than Ana/);
  assert.match(rowRefusal({ ...base, row: row({ kind: "test", createdBy: "@bo:s" }) })!, /made by someone other than Ana/);
  assert.equal(rowRefusal({ ...base, row: row({ kind: "golive", createdBy: null, ping: true }) }), null);
  assert.match(rowRefusal({ ...base, row: row({ kind: "golive", createdBy: null, ping: true, createdAt: "2026-11-10T11:59:59.000Z" }) })!, /queued before/);
  assert.match(rowRefusal({ ...base, row: row({ kind: "golive", createdBy: null, ping: true, createdAt: base.keptSince }) })!, /queued before/, "the same instant is not after");
  assert.match(rowRefusal({ ...base, row: row({ roomId: "!elsewhere" }) })!, /room is not the room Ana chose/);
  assert.match(rowRefusal({ ...base, row: row({ kind: "golive", createdBy: null, ping: false }) })!, /ping is not the one Ana set/);
});
