// The front door's key (task 72): during an update's health check the host hands the site the key
// that passes the router's closed door, and the site's own probes carry it — to this install's own
// public origins only, never to another host its settings name.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/doctor/doctorDoor.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import "../testTsx.ts";
const { doorFor } = await import("./doctorFacts.ts");

const KEY = "ab".repeat(32);
const OWN = ["https://example.test", "https://api.example.test", "https://matrix.example.test", "https://matrix.example.test/auth/"];

test("the key goes to the install's own origins, and nowhere else", () => {
  const door = doorFor(KEY, OWN);
  for (const u of ["https://example.test/.well-known/matrix/client", "https://api.example.test/stream/current",
    "https://matrix.example.test/_matrix/client/versions", "https://matrix.example.test/auth/health"]) {
    assert.deepEqual(door(u), { "X-Blackbranch-Door": KEY }, u);
  }
  for (const u of ["https://matrix.other.test/_matrix/federation/v1/version", "https://example.test.evil.test/", "http://example.test/",
    "https://example.test:8448/_matrix/federation/v1/version", "not a url"]) {
    assert.deepEqual(door(u), {}, u);
  }
});

test("no key, or one that is not the host's shape: nothing is sent", () => {
  for (const k of [null, undefined, "", "AB".repeat(32), "ab".repeat(31), `${"ab".repeat(32)}\n`]) {
    assert.deepEqual(doorFor(k, OWN)("https://example.test/"), {}, String(k));
  }
});
