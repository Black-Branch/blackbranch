// The streamer's own link scopes (the Stream info card): asked of the streamer's account only —
// never of a viewer, never of a moderator — and a streamer's link without them reads as
// "Update permissions" in Linked accounts, the existing connect flow.
// Run: node --test app/lib/platformOAuthOwner.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

process.env.TWITCH_OAUTH_CLIENT_ID = "id";
process.env.TWITCH_OAUTH_CLIENT_SECRET = "secret";
process.env.KICK_CLIENT_ID = "id";
process.env.KICK_CLIENT_SECRET = "secret";
process.env.STREAMER_MATRIX_ID = "@streamer:site.test";
const { scopesFor, missingScopes, isStreamerAccount } = await import("./platformOAuth.ts");
const { OWNER_WRITE_SCOPES } = await import("./streamInfo.ts");

test("only the streamer's account is asked for the stream-info scopes", () => {
  for (const p of ["twitch", "kick"] as const) {
    assert.ok(!scopesFor(p, false).includes(OWNER_WRITE_SCOPES[p]), `${p}: a viewer`);
    assert.ok(!scopesFor(p, true).includes(OWNER_WRITE_SCOPES[p]), `${p}: a moderator`);
    assert.ok(scopesFor(p, true, true).includes(OWNER_WRITE_SCOPES[p]), `${p}: the streamer`);
    assert.ok(scopesFor(p, true, true).includes(scopesFor(p, true).at(-1)!), `${p}: the streamer keeps the moderation scopes`);
  }
  assert.equal(isStreamerAccount("@streamer:site.test"), true);
  assert.equal(isStreamerAccount("@someone:site.test"), false);
});

test("the streamer's old link lacks the new scope: Linked accounts offers the update", () => {
  const granted = scopesFor("twitch", true).join(" ");
  assert.deepEqual(missingScopes("twitch", granted, true), []);
  assert.deepEqual(missingScopes("twitch", granted, true, true), [OWNER_WRITE_SCOPES.twitch]);
});

test("both callers pass whether the account is the streamer's", () => {
  const read = (rel: string) => {
    const raw = readFileSync(join(process.cwd(), rel), "utf8");
    const last = raw.trimEnd().split("\n").pop()!.trim();
    const src = stripComments(raw);
    assert.ok(src.trimEnd().endsWith(last), `${rel}: the read lost the end of the file`);
    return src;
  };
  assert.match(read("app/api/auth/link/[platform]/initiate/route.ts"), /scopesFor\(platform, await isModUser\(\), isStreamerAccount\(matrixId\)\)/);
  assert.match(read("app/api/account-links/route.ts"), /missingScopes\(r\.provider, r\.scope, isMod, isStreamerAccount\(matrixId\)\)/);
});
