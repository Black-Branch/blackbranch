// The "replay the last stream first" switch's save says WHAT failed (task 87, item 3.2; a should-fix
// from task 84's review). Before, every failure read "Only an admin can change this." — a server that
// was down or older than the page told an admin they were not one.
// Run: node --test app/lib/settingSaveError.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { settingSaveError } from "./settingSaveError.ts";
import { HttpError } from "./http.ts";
import { stripComments } from "./testSource.ts";

test("each failure in one plain sentence", () => {
  assert.equal(settingSaveError(new HttpError(403, "admins only")), "Only an admin can change this.");
  assert.equal(settingSaveError(new HttpError(401, "sign in first")), "You're signed out — sign in again to change this.");
  assert.equal(settingSaveError(new HttpError(404, "unknown key")), "The server doesn't know this setting yet — it needs the update this page came with.");
  for (const s of [502, 503, 504]) assert.equal(settingSaveError(new HttpError(s, "stream-api unreachable")), "Couldn't reach the server — try again.", String(s));
  assert.equal(settingSaveError(new TypeError("Failed to fetch")), "Couldn't reach the server — try again.", "no answer at all");
  assert.equal(settingSaveError(new HttpError(400, "expected true or false")), "The server refused that value, so nothing changed.");
  assert.equal(settingSaveError(new HttpError(403, "cross-site request refused")), "The server refused a request it could not tell came from this page — reload and try again.");
  assert.equal(settingSaveError(new HttpError(500, "boom")), "Couldn't save this — try again.");
});

test("the switch uses it, and never the old blanket sentence", () => {
  const src = stripComments(readFileSync(new URL("../components/CommunityEmbedManager.tsx", import.meta.url), "utf8"));
  const at = src.indexOf("const toggleReplayLast");
  assert.ok(at > 0, "vacuity: the switch's save was found");
  const body = src.slice(at, src.indexOf("});", at));
  assert.match(body, /catch \(e\) \{\s*throw new Error\(settingSaveError\(e\)\);/);
  assert.doesNotMatch(body, /Only an admin can change this/);
});
