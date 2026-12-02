// The identity merge, RUN (security read S4): a merge moves one person's chat history, money
// history and platform links onto another and cannot be undone. A non-admin moderator could merge
// any chatter into their OWN identity — and a refusal of only that was walked around: merge the
// person with an alt account's identity that is nobody's yet, then link the alt (or let a second
// site account claim it). So a merge is an admin's (lead's decision 2026-11-11; k may restore a
// moderator path as a request an admin approves), and nobody — an admin included — merges a person
// into their own identity. Previews and searches stay open to moderators. The privilege ceiling is
// the real one (modCeiling.ts); the database, the admin check and stream-api are stubs.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/mod/identity/link/selfMerge.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";

const MOD = "@morgan:site.test";
const ADMIN = "@owner:site.test";
const MINE = "aaaaaaaaaaa1";    // the actor's own identity (their site account links to it)
const OTHER = "bbbbbbbbbbb2";   // a chatter with no site account
const THIRD = "ccccccccccc3";   // another chatter with no site account — e.g. the mod's unlinked alt
const S = { actor: MOD, merges: 0, links: {} as Record<string, string[]> };
(globalThis as unknown as { __selfMerge: typeof S }).__selfMerge = S;
const G = "globalThis.__selfMerge";

stubModules({
  "@/lib/db": `export default { query: async (sql, params = []) => {
      const s = ${G};
      if (/FROM site\\.platform_links WHERE canonical_id/.test(sql)) return { rows: (s.links[params[0]] ?? []).map((m) => ({ matrix_id: m })) };
      if (/SELECT matrix_id, is_admin, is_mod, is_staff FROM site\\.users/.test(sql)) {
        return { rows: params[0].map((m) => ({ matrix_id: m, is_admin: m === "${ADMIN}", is_mod: m === "${MOD}", is_staff: false })) };
      }
      if (/FROM stream\\.users u/.test(sql)) {
        return { rows: params[0].map((id, i) => ({ id, name: "name-" + id, nickname: null, activity: 10 - i, first_seen: null, platforms: [] })) };
      }
      return { rows: [] };
    } };`,
  // admin.ts's gates over the signed-in actor; assertCanModerate is its one line over the real ceiling.
  "@/app/lib/admin": `import { checkModerationCeiling } from "@/app/lib/modCeiling";
    import pool from "@/lib/db";
    export async function requireMod() { return ${G}.actor; }
    export async function requireAdmin() { return ${G}.actor === "${ADMIN}" ? ${G}.actor : null; }
    export function assertCanModerate(actorId, target, opts) { return checkModerationCeiling(actorId, target, (s, p) => pool.query(s, p), opts); }`,
  "@/app/lib/streamApi": `export async function streamApiFetch() { ${G}.merges++; return Response.json({ survivor: "x", merged: 1 }); }`,
  "@/app/lib/modlog": `export async function appendModLog() {}`,
});

const { POST, GET } = await import("./route.ts");

// The losing side is the second id (less activity), and confirmName must match it.
async function merge(ids: [string, string]) {
  const res = await POST(new Request("https://site.test/api/mod/identity/link", {
    method: "POST", body: JSON.stringify({ canonicalIds: ids, confirmName: `name-${ids[1]}` }),
  }) as never);
  return res.status;
}
test.beforeEach(() => { S.actor = MOD; S.merges = 0; S.links = {}; });

test("a non-admin moderator merges nothing: their own identity, two other people, or an alt's", async () => {
  S.links = { [MINE]: [MOD] };
  assert.equal(await merge([MINE, OTHER]), 403, "into their own identity");
  assert.equal(await merge([OTHER, MINE]), 403, "their own identity into another's");
  assert.equal(await merge([OTHER, THIRD]), 403, "two other people — the first step of merge-then-link");
  assert.equal(S.merges, 0, "a merge reached stream-api");
});

test("a moderator still previews a merge (viewing identity links is unchanged)", async () => {
  const req = new Request(`https://site.test/api/mod/identity/link?preview=${OTHER},${THIRD}`);
  Object.defineProperty(req, "nextUrl", { value: new URL(req.url) });
  assert.equal((await GET(req as never)).status, 200);
});

test("an admin merges two other people", async () => {
  S.actor = ADMIN;
  assert.equal(await merge([OTHER, THIRD]), 200);
  assert.equal(S.merges, 1);
});

test("an admin cannot merge a person into their own identity either", async () => {
  S.actor = ADMIN;
  S.links = { [MINE]: [ADMIN] };
  assert.equal(await merge([MINE, OTHER]), 403);
  assert.equal(await merge([OTHER, MINE]), 403);
  assert.equal(S.merges, 0);
});

test("the confirm name is still checked for an admin", async () => {
  S.actor = ADMIN;
  const res = await POST(new Request("https://site.test/api/mod/identity/link", {
    method: "POST", body: JSON.stringify({ canonicalIds: [OTHER, THIRD], confirmName: "someone else" }),
  }) as never);
  assert.equal(res.status, 400);
  assert.equal(S.merges, 0);
});
