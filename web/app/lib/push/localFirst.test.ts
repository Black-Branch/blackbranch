// Turning a device off (or on again) while the Matrix session has just ended: the site's own change
// is made FIRST, then the ended answer goes out (the route's 401), never instead of it. Run for real;
// the two actions that use it are read from source.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../testSource.ts";
import { localFirst } from "./localFirst.ts";

class Ended extends Error {}

test("an ended session: the local change runs, THEN the ended error is thrown (and the homeserver part is skipped)", async () => {
  const order: string[] = [];
  await assert.rejects(
    localFirst(async () => { order.push("session"); throw new Ended("revoked"); }, async () => { order.push("remote"); }, async () => { order.push("local"); return 1; }),
    (e) => e instanceof Ended,
  );
  assert.deepEqual(order, ["session", "local"]);
});

test("a live session: the homeserver part first, then the local one, its answer returned; a failing homeserver part never stops the local one", async () => {
  const order: string[] = [];
  const out = await localFirst(async () => "s", async (s) => { order.push(`remote:${s}`); }, async () => { order.push("local"); return "done"; });
  assert.equal(out, "done");
  assert.deepEqual(order, ["remote:s", "local"]);
  const out2 = await localFirst(async () => "s", async () => { throw new Error("hs down"); }, async () => "still");
  assert.equal(out2, "still");
  // No session (nothing to remove upstream): local only.
  const seen: string[] = [];
  assert.equal(await localFirst(async () => null, async () => { seen.push("remote"); }, async () => 3), 3);
  assert.deepEqual(seen, []);
});

test("stop and subscribe go through it: the device's own change is inside, the session resolved by it", () => {
  const src = stripComments(readFileSync(join(process.cwd(), "app/lib/push/pushServer.ts"), "utf8"));
  assert.match(src, /localFirst\(row\?\.matrix_pushkey \? mySession : async \(\) => null, \(s\) => dropPusher\(row!, s\), \(\) => devices\.stop\(who\.matrixId, body\.id\)\)/);
  assert.match(src, /localFirst\(old \? mySession : async \(\) => null, \(m\) => dropPusher\(old!, m\), \(\) => devices\.subscribe\(who, body, keys\.publicKey, userAgent\)\)/);
  // Read to the end of the file (the Doctor's facts are last).
  assert.match(src, /export async function pushFacts\(\)/);
});
