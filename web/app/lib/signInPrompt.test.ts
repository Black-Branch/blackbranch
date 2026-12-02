// Task 65: "Create account" lands on the account server's register screen; "Sign in" on its sign-in
// screen. The route asks for the register screen only through signInPrompt, and only for `true`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signInPrompt } from "./signInPrompt.ts";
import { stripComments } from "./testSource.ts";

test("only a literal create: true asks for the register screen", () => {
  assert.equal(signInPrompt({ deviceId: "webabc1234", create: true }), "create");
  for (const v of [false, "true", 1, null, undefined, {}, ["create"]]) {
    assert.equal(signInPrompt({ deviceId: "webabc1234", create: v }), null, JSON.stringify(v));
  }
  assert.equal(signInPrompt(null), null);
  assert.equal(signInPrompt("create"), null);
});

test("the initiate route sets prompt from signInPrompt alone, after everything else it already sends", () => {
  const route = stripComments(readFileSync(join(process.cwd(), "app/api/auth/mas-initiate/route.ts"), "utf8"));
  assert.match(route, /const prompt = signInPrompt\(body\);\s*if \(prompt\) url\.searchParams\.set\("prompt", prompt\);/);
  assert.equal((route.match(/searchParams\.set\("prompt"/g) ?? []).length, 1, "one writer of prompt");
  // The device scope, PKCE and state are unchanged by it.
  assert.match(route, /url\.searchParams\.set\("code_challenge_method", "S256"\);/);
  assert.match(route, /return Response\.json\(\{ authorizationUrl: url\.toString\(\) \}\);\s*\}\s*$/, "END anchor");
});
