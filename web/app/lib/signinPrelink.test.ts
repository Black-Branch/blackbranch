// The sign-in pre-link's proof reader and its outcomes (signinPrelink.ts), against a fake MAS
// answering in the shape MAS 1.26's admin API really has (recorded from a private MAS 1.26:
// GET /upstream-oauth-links?filter[user]=…, GET /upstream-oauth-providers/<id>).
//   • the proof is MAS's verified upstream subject — the account's own link, a pre-link slot's
//     fixed provider id at that slot's issuer, a platform-shaped id; anything else links nothing;
//   • a refused or unreachable admin API links nothing and never throws;
//   • first sign-in links (one identity merge), the next is a no-op (RETRY), refusals are marked.
// Run: node --test app/lib/signinPrelink.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readUpstreamProofs, prelinkOnSignIn, PRELINK_SLOTS, type PrelinkDeps } from "./signinPrelink.ts";
import type { MasAdmin } from "./matrixMasAdmin.ts";
import type { LinkClaim, LinkResult } from "./platformAccountLink.ts";

const TWITCH = "01M6W7E48SP2C7JKD41P73GKF0";
const DISCORD = "01M6W7E48SQRP7WM6CF3PM0QQH";
const GOOGLE = "01M6W7E48RDHCVFV08SQ68SZTB";
const ME = "01M71EQ1QKVTDHYXMH9N4TQHEX";

type Link = { provider_id: string; subject: string; user_id: string; human_account_name: string | null };
const linkRow = (id: string, a: Link) => ({
  type: "upstream-oauth-link", id,
  attributes: { created_at: "2026-11-10T00:46:17.868786Z", ...a },
  links: { self: `/api/admin/v1/upstream-oauth-links/${id}` }, meta: { page: { cursor: id } },
});

type Mas = { token?: "ok" | "refused" | "throws"; user?: { id: string; deactivated?: boolean } | null; links?: Link[] | "500"; issuers?: Record<string, string> };

function fakeAdmin(m: Mas): MasAdmin & { calls: string[] } {
  const calls: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const issuers = m.issuers ?? { [TWITCH]: "https://id.twitch.tv/oauth2", [DISCORD]: "https://discord.com", [GOOGLE]: "https://accounts.google.com" };
  return {
    calls,
    base: "https://mas.test/api/admin/v1",
    token: async () => {
      calls.push("token");
      if (m.token === "throws") throw new Error("boom");
      return m.token === "refused" ? { ok: false, code: "not_allowed" } : { ok: true, token: "t" };
    },
    fetch: (async (url: string) => {
      const u = new URL(url);
      calls.push(u.pathname.replace("/api/admin/v1", ""));
      if (u.pathname.includes("/users/by-username/")) {
        if (m.user === null) return json(404, { errors: [{ title: "not found" }] });
        const user = m.user ?? { id: ME };
        return json(200, { data: { type: "user", id: user.id, attributes: { username: "alice", deactivated_at: user.deactivated ? "2026-01-01T00:00:00Z" : null } } });
      }
      if (u.pathname.endsWith("/upstream-oauth-links")) {
        assert.equal(u.searchParams.get("filter[user]"), (m.user ?? { id: ME }).id, "links were not asked for THIS account");
        if (m.links === "500") return json(500, {});
        return json(200, { meta: { count: (m.links ?? []).length }, data: (m.links ?? []).map((l, i) => linkRow(`01M71EQ1RC2RGQF7M5C7MNZN${String(i).padStart(2, "0")}`, l)) });
      }
      const pid = u.pathname.split("/").at(-1)!;
      if (!issuers[pid]) return json(404, {});
      return json(200, { data: { type: "upstream-oauth-provider", id: pid, attributes: { issuer: issuers[pid], human_name: "x", disabled_at: null } } });
    }) as typeof fetch,
  };
}

const twitch: Link = { provider_id: TWITCH, subject: "123456789", user_id: ME, human_account_name: "AliceTV" };
const discord: Link = { provider_id: DISCORD, subject: "1122334455667788990", user_id: ME, human_account_name: "alice_d" };

test("the proof: the account's own Twitch and Discord links, as MAS verified them", async () => {
  const r = await readUpstreamProofs(fakeAdmin({ links: [twitch, discord, { provider_id: GOOGLE, subject: "108000000000000000001", user_id: ME, human_account_name: "a@b.c" }] }), "alice");
  assert.deepEqual(r, { ok: true, proofs: [
    { platform: "twitch", platformUserId: "123456789", accountName: "AliceTV" },
    { platform: "discord", platformUserId: "1122334455667788990", accountName: "alice_d" },
  ] });
  assert.deepEqual(PRELINK_SLOTS.map((s) => s.platform), ["twitch", "discord"], "Google and OpenID prove no platform identity");
});

test("a forged or absent proof links nothing", async () => {
  const none = { ok: true, proofs: [] };
  // Another account's link (MAS would not return it for this filter; if it did, it is not ours).
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: [{ ...twitch, user_id: "01M71EQ1QKVTDHYXMH9N4TQHEY" }] }), "alice"), none);
  // A subject that is no Twitch id: a name, an address.
  for (const subject of ["AliceTV", "a@b.c", "", "12 34", "1".repeat(21)]) {
    assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: [{ ...twitch, subject }] }), "alice"), none, `subject ${JSON.stringify(subject)} was taken as a proof`);
  }
  // The fixed id at another issuer (an operator pointed the slot elsewhere): not Twitch's proof.
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: [twitch], issuers: { [TWITCH]: "https://id.example.test" } }), "alice"), none);
  // The provider unknown to MAS's admin API.
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: [twitch], issuers: {} }), "alice"), none);
  // Two Twitch links on one account: neither is "the" account.
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: [twitch, { ...twitch, subject: "987654321" }] }), "alice"), none);
  // No such account, or a deactivated one.
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ user: null, links: [twitch] }), "alice"), none);
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ user: { id: ME, deactivated: true }, links: [twitch] }), "alice"), none);
  // An issuer differing only by a trailing slash is the same issuer.
  assert.equal((await readUpstreamProofs(fakeAdmin({ links: [twitch], issuers: { [TWITCH]: "https://id.twitch.tv/oauth2/" } }), "alice") as { proofs: unknown[] }).proofs.length, 1);
});

test("an admin API that cannot be asked is not an answer", async () => {
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ token: "refused" }), "alice"), { ok: false, code: "not_allowed" });
  assert.deepEqual(await readUpstreamProofs(fakeAdmin({ links: "500" }), "alice"), { ok: false, code: "links_http_500" });
});

// ── the outcome per sign-in ─────────────────────────────────────────────────

function deps(admin: MasAdmin, results: LinkResult[]) {
  const claims: LinkClaim[] = [];
  const sql: { sql: string; params: unknown[] }[] = [];
  const merges: string[] = [];
  const warns: string[] = [];
  const d: PrelinkDeps = {
    admin, serverName: "site.test",
    claim: async (c) => { claims.push(c); return results.shift() ?? { linked: true, canonicalId: null, created: false }; },
    query: async (s, p) => { sql.push({ sql: s, params: p }); return { rows: [] }; },
    merge: async (m) => { merges.push(m); },
    log: { warn: (s: string) => { warns.push(s); } },
  };
  return { d, claims, sql, merges, warns };
}

test("first sign-in links through the claim in identity mode; the RETRY (next sign-in) is a no-op", async () => {
  const admin = fakeAdmin({ links: [twitch] });
  const first = deps(admin, [{ linked: true, canonicalId: "0123456789ab", created: true }]);
  assert.deepEqual(await prelinkOnSignIn("@alice:site.test", first.d), { twitch: "linked" });
  assert.deepEqual(first.claims, [{
    matrixId: "@alice:site.test", platform: "twitch", platformUserId: "123456789", displayName: "AliceTV",
    accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true,
  }], "not an identity claim of exactly the proved account");
  assert.deepEqual(first.merges, ["@alice:site.test"], "identities merged once, as a manual link does");
  assert.deepEqual(first.warns, ["[prelink] twitch=linked"], "one outcome line, no ids");

  const again = deps(admin, [{ linked: true, canonicalId: "0123456789ab", created: false }]);
  assert.deepEqual(await prelinkOnSignIn("@alice:site.test", again.d), { twitch: "already" });
  assert.deepEqual(again.merges, [], "a no-op sign-in merged again");
  assert.deepEqual(again.warns, [], "a no-op sign-in logged");
});

test("refusals are remembered as their value; an unlinked account is left alone", async () => {
  const admin = fakeAdmin({ links: [twitch, discord] });
  const r = deps(admin, [{ linked: false, owner: "@sam:site.test" }, { linked: false, owner: null, reason: "other_account_here" }]);
  assert.deepEqual(await prelinkOnSignIn("@alice:site.test", r.d), { twitch: "held_elsewhere", discord: "other_account_here" });
  const marks = r.sql.filter((q) => /INSERT INTO site\.prelink_marks/.test(q.sql)).map((q) => q.params);
  assert.deepEqual(marks, [["@alice:site.test", "twitch", "123456789", "held_elsewhere"], ["@alice:site.test", "discord", "1122334455667788990", "other_account_here"]]);
  assert.match(r.sql.find((q) => /INSERT/.test(q.sql))!.sql, /WHERE site\.prelink_marks\.kind <> 'unlinked'/, "a refusal could overwrite a deliberate unlink");
  assert.ok(r.sql.findIndex((q) => /^DELETE FROM site\.prelink_marks/.test(q.sql)) === 0, "last sign-in's refusals are not cleared first");
  assert.ok(!r.warns.join(" ").includes("@sam"), "the other holder was named in the log");

  const u = deps(admin, [{ linked: false, owner: null, reason: "unlinked" }, { linked: true, canonicalId: null, created: true }]);
  assert.deepEqual(await prelinkOnSignIn("@alice:site.test", u.d), { twitch: "unlinked", discord: "linked" });
  assert.equal(u.sql.filter((q) => /INSERT/.test(q.sql)).length, 0);
  assert.deepEqual(u.merges, [], "no stream identity yet: nothing to merge");
});

test("an account on another server, a refused admin API, a throwing one: nothing linked, nothing thrown", async () => {
  const outside = deps(fakeAdmin({ links: [twitch] }), []);
  assert.equal(await prelinkOnSignIn("@alice:elsewhere.test", outside.d), null);
  assert.deepEqual((outside.d.admin as unknown as { calls: string[] }).calls, [], "MAS was asked about an outside account");
  for (const token of ["refused", "throws"] as const) {
    const r = deps(fakeAdmin({ token, links: [twitch] }), []);
    assert.equal(await prelinkOnSignIn("@alice:site.test", r.d), null);
    assert.deepEqual(r.claims, []);
    assert.deepEqual(r.sql, [], "marks were touched without an answer");
    assert.equal(r.warns.length, 1);
  }
});

test("the sign-in schedules the pre-link only once it has succeeded (source)", async () => {
  const { readFileSync } = await import("node:fs");
  const { stripComments } = await import("./testSource.ts");
  const src = stripComments(readFileSync(new URL("../api/auth/mas-callback/route.ts", import.meta.url), "utf8"));
  const session = src.indexOf("INSERT INTO site.user_sessions");
  const handoff = src.indexOf("createLoginHandoff(");
  const pre = src.indexOf("after(() => prelinkAfterSignIn(matrixId));");
  const done = src.indexOf("/auth/federated-complete?token=");
  assert.ok(session > 0 && handoff > session && pre > handoff && done > pre, "the pre-link is not scheduled between the hand-off and the final redirect");
  assert.equal(src.split("prelinkAfterSignIn(").length, 2, "scheduled more than once");
  // End anchor: the route's last statement was read.
  assert.match(src, /federated-complete\?token=\$\{pendingToken\}`, BASE_URL\)\);\s*\}\s*$/);
});
