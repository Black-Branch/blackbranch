// Linked accounts › Link Discord, and what the link joins (task 70, ADR 0158) — the pure halves:
//   • the Discord leg (discordIdentity.ts): PKCE + the app's secret, the smallest scope, a capped
//     answer, and the token revoked whatever happened (nothing kept);
//   • the callback's end (identityLink.ts): the ONE claim path in identity mode, by hand; held
//     elsewhere is refused in words, never moved; a RETRY of a used callback changes nothing;
//   • the platform config: Discord asks `identify` only and never offers "Update permissions";
//   • the bridge's answer (doorSims), the consent-gated looks (puppetLooks), one member-list row per
//     person, and the refresher's throttle across a RESTART;
//   • the wiring (source): the link starts same-origin only, the callback's identity branch runs after
//     the session check, and a mod action resolves a puppet to its person BEFORE the ceiling.
// The SQL runs against real Postgres in discordPuppets.db.test.ts and discordLinkClaim.db.test.ts.
// Run: env -u DATABASE_URL node --test app/lib/discordAccountLink.test.ts
import "./testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";
import { discordIdentity, DISCORD_ENDPOINTS } from "./discordIdentity.ts";
import { linkIdentityOnly, type IdentityLinkDeps } from "./identityLink.ts";
import { createPuppetRefresher, puppetLooks } from "./discordPuppets.ts";
import { aliased, oneRowPerPerson, withPersons } from "./puppetAlias.ts";
import { personIdOf } from "./userStyleStore.ts";
import { doorSims } from "./community/discordDoor.ts";
import type { LinkClaim, LinkResult } from "./platformAccountLink.ts";

process.env.SIGNIN_DISCORD_CLIENT_ID = "1568425006407350000";
process.env.SIGNIN_DISCORD_CLIENT_SECRET = "dc-secret";
const { getPlatformConfig, missingScopes, scopesFor } = await import("./platformOAuth.ts");

const APP = { clientId: "1568425006407350000", clientSecret: "dc-secret" };
const ID = "600000000000000001";
type Call = { url: string; init: RequestInit };

/** A fake Discord: token, @me and revoke answers by path; every call recorded. */
function fakeDiscord(o: { token?: Response | "throw"; me?: Response | "throw" } = {}) {
  const calls: Call[] = [];
  const f = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (url === DISCORD_ENDPOINTS.token) {
      if (o.token === "throw") throw new Error("down");
      return o.token ?? Response.json({ access_token: "dc-token", token_type: "Bearer", scope: "identify" });
    }
    if (url === DISCORD_ENDPOINTS.me) {
      if (o.me === "throw") throw new Error("down");
      return o.me ?? Response.json({ id: ID, username: "casey", global_name: "Casey" });
    }
    if (url === DISCORD_ENDPOINTS.revoke) return new Response(null, { status: 200 });
    throw new Error(`unexpected ${url}`);
  };
  const revoked = () => calls.filter((c) => c.url === DISCORD_ENDPOINTS.revoke).map((c) => new URLSearchParams(String(c.init.body)).get("token"));
  return { f, calls, revoked };
}

test("discord_identity: the code is exchanged with PKCE and the app's secret, the account read, the token revoked at once", async () => {
  const d = fakeDiscord();
  const r = await discordIdentity(APP, "the-code", "the-verifier", "https://site.test/api/auth/link/discord/callback", d.f);
  assert.deepEqual(r, { ok: true, id: ID, name: "Casey" });
  const ex = new URLSearchParams(String(d.calls[0]!.init.body));
  assert.deepEqual([ex.get("grant_type"), ex.get("code"), ex.get("code_verifier"), ex.get("client_id"), ex.get("client_secret"), ex.get("redirect_uri")],
    ["authorization_code", "the-code", "the-verifier", APP.clientId, "dc-secret", "https://site.test/api/auth/link/discord/callback"]);
  assert.equal((d.calls[1]!.init.headers as Record<string, string>).Authorization, "Bearer dc-token");
  assert.deepEqual(d.revoked(), ["dc-token"], "the token must not outlive the read");
  for (const c of d.calls) {
    assert.equal(c.init.redirect, "manual", `${c.url} follows redirects`);
    assert.ok(c.init.signal instanceof AbortSignal, `${c.url} has no deadline`);
  }
});

test("discord_identity: every failure is a fixed code, and a token that was issued is revoked anyway", async () => {
  const t1 = fakeDiscord({ token: new Response("no", { status: 400 }) });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", t1.f), { ok: false, code: "token_exchange_failed" });
  assert.deepEqual(t1.revoked(), [], "no token, nothing to revoke");
  const t2 = fakeDiscord({ token: "throw" });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", t2.f), { ok: false, code: "token_exchange_failed" });
  const m1 = fakeDiscord({ me: new Response("{}", { status: 401 }) });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", m1.f), { ok: false, code: "user_info_failed" });
  assert.deepEqual(m1.revoked(), ["dc-token"]);
  const m2 = fakeDiscord({ me: Response.json({ id: "casey", username: "casey" }) });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", m2.f), { ok: false, code: "user_info_parse_failed" }, "an id not in a snowflake's shape");
  assert.deepEqual(m2.revoked(), ["dc-token"]);
  // A huge answer is cut off, never buffered whole.
  const m3 = fakeDiscord({ me: new Response(JSON.stringify({ id: ID, username: "x".repeat(40_000) })) });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", m3.f), { ok: false, code: "user_info_parse_failed" });
  const m4 = fakeDiscord({ me: "throw" });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", m4.f), { ok: false, code: "user_info_failed" });
  assert.deepEqual(m4.revoked(), ["dc-token"]);
  // No name at all is still the account (the id is the proof); a name is kept short.
  const n = fakeDiscord({ me: Response.json({ id: ID, username: "", global_name: null }) });
  assert.deepEqual(await discordIdentity(APP, "c", "v", "r", n.f), { ok: true, id: ID, name: "" });
});

function linkDeps(result: LinkResult | "throw", who = { ok: true as const, id: ID, name: "Casey" }) {
  const claims: LinkClaim[] = [];
  const after: string[] = [];
  const warns: string[] = [];
  const deps: IdentityLinkDeps = {
    identify: async () => who,
    claim: async (c) => { claims.push(c); if (result === "throw") throw new Error("db down"); return result; },
    afterLink: (id) => { after.push(id); },
    successUrl: "https://site.test/",
    log: { warn: (m: string) => { warns.push(m); } },
  };
  return { deps, claims, after, warns };
}
const ARGS = { platform: "discord", matrixId: "@casey:site.test", code: "c", codeVerifier: "v", redirectUri: "r", app: APP };
const where = (r: Response) => new URL(r.headers.get("location")!);

test("link_identity: a proved Discord account is linked to the signed-in account by hand, with no token, and its puppet is read after", async () => {
  const l = linkDeps({ linked: true, canonicalId: null, created: true });
  const r = await linkIdentityOnly(ARGS, l.deps);
  assert.equal(r.status, 302);
  assert.equal(where(r).searchParams.get("linked"), "discord");
  assert.deepEqual(l.claims, [{ matrixId: "@casey:site.test", platform: "discord", platformUserId: ID, displayName: "Casey",
    accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true, byHand: true }]);
  assert.deepEqual(l.after, [ID]);
});

test("link_identity: an account held by another site account is refused in words, never moved; one already holding another Discord account too", async () => {
  const held = linkDeps({ linked: false, owner: "@other:site.test" });
  const r = await linkIdentityOnly(ARGS, held.deps);
  assert.deepEqual([where(r).searchParams.get("error"), where(r).searchParams.get("platform")], ["already_linked", "discord"]);
  assert.deepEqual(held.after, [], "a refused link reads nothing from the bridge");
  assert.ok(!held.warns.join(" ").includes("@other") && !held.warns.join(" ").includes(ID), "an id in the log line");
  const other = linkDeps({ linked: false, owner: null, reason: "other_account_here" });
  assert.equal(where(await linkIdentityOnly(ARGS, other.deps)).searchParams.get("error"), "other_account_here");
  const down = linkDeps("throw");
  assert.equal(where(await linkIdentityOnly(ARGS, down.deps)).searchParams.get("error"), "link_failed");
});

test("link_identity_retry: a used callback (Discord refuses the code twice) claims nothing; a second link by the holder is a no-op that still says linked", async () => {
  const used = linkDeps({ linked: true, canonicalId: null, created: true }, { ok: false, code: "token_exchange_failed" } as never);
  assert.equal(where(await linkIdentityOnly(ARGS, used.deps)).searchParams.get("error"), "token_exchange_failed");
  assert.deepEqual(used.claims, []);
  const again = linkDeps({ linked: true, canonicalId: null, created: false });
  assert.equal(where(await linkIdentityOnly(ARGS, again.deps)).searchParams.get("linked"), "discord");
});

test("discord config: the sign-in provider's own application, scope identify only, never 'Update permissions'", () => {
  const c = getPlatformConfig("discord");
  assert.ok(c, "configured from signin.discord.clientId + clientSecret");
  assert.equal(c.clientId, APP.clientId);
  assert.equal(c.identityOnly, true);
  assert.deepEqual(scopesFor("discord", true, true), ["identify"], "a mod or the streamer is asked for nothing more");
  assert.deepEqual(missingScopes("discord", null, true, true), [], "an identity link (no scope recorded) offers no update");
  assert.equal(c.authorizationUrl, DISCORD_ENDPOINTS.authorize);
});

test("door_sims: only asked ids in a snowflake's shape are sent; only asked ids with a Matrix id come back; garbage is null", async () => {
  const cfg = { base: "http://10.0.0.5:6694", key: "k".repeat(40) };
  const seen: string[] = [];
  const answer = (body: unknown) => async (url: string) => { seen.push(url); return Response.json(body); };
  const sims = await doorSims(cfg, [ID, "12", ID, "600000000000000002"], answer({ v: 1, sims: [
    { userId: ID, mxid: "@_ooye_casey:site.test" }, { userId: "600000000000000009", mxid: "@_ooye_x:site.test" }, { userId: "600000000000000002", mxid: "not an id" },
  ] }));
  assert.deepEqual(sims, [{ userId: ID, mxid: "@_ooye_casey:site.test" }]);
  assert.equal(seen[0], `http://10.0.0.5:6694/v1/sims?ids=${ID},600000000000000002`);
  assert.equal(await doorSims(cfg, [ID], answer({ v: 2, sims: [] })), null);
  assert.equal(await doorSims(cfg, [ID], answer([])), null);
  const before = seen.length;
  assert.equal(await doorSims("bad", [ID], answer({ v: 1, sims: [] })), null);
  assert.equal(await doorSims(null, [ID], answer({ v: 1, sims: [] })), null);
  assert.equal(await doorSims(cfg, ["nope"], answer({ v: 1, sims: [] })), null);
  assert.equal(seen.length, before, "nothing asked without a door or an id");
});

test("looks: a shown puppet answers as its person (name, colour, badges, nickname), the person names their puppet; one row per person", () => {
  const P = "@_ooye_casey:site.test", S = "@casey:site.test";
  const looks = puppetLooks([P, S, "@x:site.test"], [{ puppet_mxid: P, person: S, person_name: "Casey here" }]);
  assert.deepEqual(looks, { [P]: { a: S, n: "Casey here" }, [S]: { d: P } });
  assert.deepEqual(puppetLooks([P], [{ puppet_mxid: P, person: S, person_name: null }, { puppet_mxid: P, person: "@two:site.test", person_name: "Two" }]), {},
    "a puppet two people would claim is nobody's");
  assert.deepEqual(withPersons([P, "@x:site.test"], looks).sort(), [P, S, "@x:site.test"].sort());
  assert.deepEqual(aliased([P, S, "@x:site.test"], looks, { [S]: "#ff0000" }), { [P]: "#ff0000", [S]: "#ff0000" });
  assert.equal(personIdOf(looks, P), S);
  assert.equal(personIdOf(looks, "@x:site.test"), "@x:site.test");
  assert.equal(personIdOf({ [P]: { a: "not an id" } }, P), P);
  // Both in the room: the person's row stays (with the Discord glyph), the puppet's goes.
  assert.deepEqual(oneRowPerPerson([P, S, "@x:site.test"], looks), { ids: [S, "@x:site.test"], alsoDiscord: new Set([S]) });
  // Only the puppet in the room: its row stays, under the person's name.
  assert.deepEqual(oneRowPerPerson([P], looks), { ids: [P], alsoDiscord: new Set() });
});

test("look_wears_the_picture: a line that wears a person's name wears their picture — in this room if they are here, else their site picture, else their letter; a line that does not keeps its own", async () => {
  const { lookAvatar } = await import("./userStyleStore.ts");
  const P = "@_ooye_casey:site.test", S = "@casey:site.test";
  const inRoom = (m: Record<string, string>) => (id: string) => m[id] ?? null;
  assert.equal(lookAvatar({}, P, "mxc://discord/own", inRoom({})), "mxc://discord/own", "switch off: the Discord picture, as today");
  assert.equal(lookAvatar({ [P]: { a: S, v: "mxc://site/v" } }, P, "mxc://discord/own", inRoom({ [S]: "mxc://site/fresh" })), "mxc://site/fresh", "the person's own picture in this room first");
  assert.equal(lookAvatar({ [P]: { a: S, v: "mxc://site/v" } }, P, "mxc://discord/own", inRoom({})), "mxc://site/v");
  assert.equal(lookAvatar({ [P]: { a: S } }, P, "mxc://discord/own", inRoom({})), null, "no site picture: their letter, never the Discord picture under their name");
  assert.equal(lookAvatar({ [P]: { a: S, v: "https://evil/x.png" } }, P, "mxc://discord/own", inRoom({})), null, "only an mxc address is a picture");
  // The looks answer carries the picture only in its own shape.
  const rows = (v: string | null) => [{ puppet_mxid: P, person: S, person_name: "Casey", person_avatar: v }];
  assert.deepEqual(puppetLooks([P], rows("mxc://site.test/abc")), { [P]: { a: S, n: "Casey", v: "mxc://site.test/abc" } });
  assert.deepEqual(puppetLooks([P], rows("javascript:x")), { [P]: { a: S, n: "Casey" } });
  assert.deepEqual(puppetLooks([P], rows(null)), { [P]: { a: S, n: "Casey" } });
});

test("one_decision_per_surface: every surface that switches the name to the person switches the picture with it, and draws the Discord mark from the one component", () => {
  // Derived, not listed by hand: the files that read personIdOf (the name/badge/nickname switch).
  const surfaces = ["../components/MatrixMessageRow.tsx", "../features/community/MemberList.tsx", "../components/MemberCard.tsx"];
  for (const f of surfaces) {
    const s = src(f);
    assert.match(s, /personIdOf\(/, `vacuity: ${f} no longer switches the name`);
    assert.match(s, /lookAvatar\(looks, /, `${f}: the name switches but the picture does not`);
    assert.doesNotMatch(s, /<Avatar mxcUrl=\{memberAvatar\(/, `${f}: a picture still read straight from the bridged member`);
  }
  // The row's name element is the same as a native line's: the mark is a sibling in the name group.
  const row = src("../components/MatrixMessageRow.tsx");
  assert.match(row, /\{nameInner\}\s*<\/button>/, "the mark is back inside the name button");
  assert.match(row, /\{nameInner\}\s*<\/span>/, "the mark is back inside the name span");
  assert.match(row, /\{fromDiscord && <NameMark platform="discord" fontSize="var\(--text-row-name\)" corner \/>\}/, "the mark takes the pronoun symbol's corner (task 84)");
  // One component for the mark beside a name, everywhere.
  for (const f of ["../components/MatrixMessageRow.tsx", "../features/community/MemberList.tsx", "../components/MemberCard.tsx", "../components/forum/PostCard.tsx",
    "../features/community/ThreadsListPanel.tsx", "../features/community/ChannelColumn.tsx"]) {
    const s = src(f);
    assert.doesNotMatch(s, /<PlatformIcon platform="discord"/, `${f}: a hand-drawn Discord mark`);
    assert.match(s, /<NameMark platform="discord"/, `vacuity: ${f} draws no Discord mark`);
  }
});

test("no_staff_badge_on_discord: a person's Discord line keeps their ordinary badges and loses the staff ones", async () => {
  const { withoutStaffBadges } = await import("./puppetAlias.ts");
  const fan = { id: 1, name: "Fan" }, mod = { id: 2, name: "Mod" }, flagged = { id: 3, name: "Staff", isMod: true }, sub = { id: 4, name: "Sub", isSubscriber: true };
  assert.deepEqual(withoutStaffBadges([fan, mod, flagged, sub], 2), [fan, sub]);
  assert.deepEqual(withoutStaffBadges([fan, mod], null), [fan, mod], "no mod badge set: only the flagged ones go");
  const row = src("../components/MatrixMessageRow.tsx");
  assert.match(row, /const badges = personId !== senderId \? withoutStaffBadges\(badgesForMatrixId\(badgeState, personId\), badgeState\.modBadgeId\) : badgesForMatrixId\(badgeState, senderId\);/);
});

test("refresher_restart: one pass at a time, at most one per interval, a failure waits too; a restarted process may ask at once", async () => {
  let t = 0;
  let runs = 0;
  let fail = false;
  let release: () => void = () => {};
  const run = () => { runs++; return fail ? Promise.reject(new Error("door down")) : new Promise<void>((r) => { release = r; }); };
  const kick = createPuppetRefresher(run, 600_000, () => t);
  const first = kick();
  assert.ok(first);
  assert.equal(kick(), first, "a second ask while one runs joins it");
  release(); await first;
  t += 1000;
  assert.equal(kick(), null, "inside the interval: nothing");
  assert.equal(runs, 1);
  t += 600_000; fail = true;
  await kick();
  assert.equal(runs, 2);
  t += 1000;
  assert.equal(kick(), null, "a failed pass is not retried at once");
  // restart: a new process has a new refresher with no memory of the last pass.
  const fresh = createPuppetRefresher(run, 600_000, () => t);
  await fresh();
  assert.equal(runs, 3);
});

const src = (p: string) => stripComments(readFileSync(join(import.meta.dirname, p), "utf8"));

test("wiring: the link starts same-origin only; the identity branch comes after the session check; a mod action resolves the puppet before the ceiling", () => {
  const init = src("../api/auth/link/[platform]/initiate/route.ts");
  const same = init.indexOf("if (!sameOriginRequest(req.headers))");
  const user = init.indexOf("await requireUser()");
  assert.ok(same > 0 && user > same, "the same-origin check is not first");
  const cb = src("../api/auth/link/[platform]/callback/route.ts");
  const state = cb.indexOf("stateData.state !== stateParam");
  const session = cb.indexOf("session.user.id !== stateData.matrixId");
  const ident = cb.indexOf("if (config.identityOnly)");
  const exchange = cb.indexOf("const tokenRes = await fetch(config.tokenUrl");
  assert.ok(state > 0 && session > state && ident > session && exchange > ident, "the identity branch skips a check, or runs after the token exchange");
  const ban = src("../api/mod/ban/route.ts");
  for (const fn of ["export async function POST", "export async function DELETE"]) {
    const at = ban.indexOf(fn);
    const resolve = ban.indexOf("await moderationTarget(", at);
    const ceiling = ban.indexOf("await assertCanModerate(mod, guardTarget)", at);
    assert.ok(at > 0 && resolve > at && ceiling > resolve, `${fn}: the ceiling judges the puppet, not the person`);
  }
  const get = ban.indexOf("export async function GET");
  assert.ok(ban.indexOf("await moderationTarget(", get) < ban.indexOf("export async function POST"), "GET status reads the puppet, not the person");
  // F2: the state is sealed at the start and opened by the one reader at the end — never plain JSON.
  assert.ok(init.indexOf("cookieStore.set(cookie.name, sealState(LINK_STATE_PURPOSE,") > same, "the initiate's state is not sealed");
  assert.doesNotMatch(init, /JSON\.stringify\(\{ state, codeVerifier/);
  assert.ok(cb.indexOf("readLinkState(rawCookie, stateSecrets())") > 0 && cb.indexOf("readLinkState(rawCookie") < state, "the callback reads the state another way");
  assert.doesNotMatch(cb, /JSON\.parse\(rawCookie\)/);
  assert.doesNotMatch(init + cb, /"mx_link_state"/, "a bare cookie name outside linkState.ts");
  // End anchors: each file was read to its end.
  assert.match(init, /return Response\.json\(\{ authorizationUrl: url\.toString\(\) \}\);\s*\}\s*$/);
  assert.match(cb, /\?linked=\$\{platform\}[\s\S]*\);\s*\}\s*$/);
  assert.match(ban, /export async function DELETE[\s\S]*\n\}\s*$/);
});
