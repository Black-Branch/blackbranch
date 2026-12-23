// A past stream's address: the old page's address goes to the main page with the stream and the
// moment kept; the main page reads both; the address bar follows the player and drops a copied
// link's moment once opened. Run: node --test app/lib/replayAddress.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressFor, oldStreamAddress, readReplayAddress } from "./replayAddress.ts";

test("/streams/x?t=90 goes to /?stream=x&t=90 (the proxy's 307); other paths are not touched", () => {
  assert.equal(oldStreamAddress("/streams/x", "90"), "/?stream=x&t=90");
  assert.equal(oldStreamAddress("/streams/x/", null), "/?stream=x");
  assert.equal(oldStreamAddress("/streams/a%20b", "1h2m3s"), "/?stream=a+b&t=1h2m3s");
  assert.equal(oldStreamAddress("/streams/x/more", "90"), null);
  assert.equal(oldStreamAddress("/api/streams/x", null), null);
  assert.equal(oldStreamAddress("/", null), null);
});

test("the main page reads the stream and the moment (seconds or 1h2m3s)", () => {
  assert.deepEqual(readReplayAddress({ stream: "x", t: "90" }), { streamId: "x", t: 90 });
  assert.deepEqual(readReplayAddress({ stream: ["x", "y"], t: "1h2m3s" }), { streamId: "x", t: 3723 });
  assert.deepEqual(readReplayAddress({ stream: "x", t: "soon" }), { streamId: "x", t: null });
  assert.equal(readReplayAddress({ t: "90" }), null);
  assert.equal(readReplayAddress({ stream: " " }), null);
});

test("the address bar: the stream while it plays, nothing of it once the player leaves; `t` never stays", () => {
  assert.equal(addressFor("https://example.org/", "x"), "/?stream=x");
  assert.equal(addressFor("https://example.org/?stream=x&t=90", "x"), "/?stream=x");
  assert.equal(addressFor("https://example.org/?stream=x&t=90", null), "/");
  assert.equal(addressFor("https://example.org/?other=1#h", "y"), "/?other=1&stream=y#h");
});
