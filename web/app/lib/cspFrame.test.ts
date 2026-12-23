// A past stream's page frames this install's PeerTube (proxy.ts passes its origin): the origin joins
// frame-src and nothing else, and without it the policy is as before.
// Run: node --test app/lib/cspFrame.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { contentSecurityPolicy } from "./csp.ts";

const directive = (p: string, name: string) => p.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

test("the PeerTube origin is allowed as a frame and nowhere else", () => {
  const plain = contentSecurityPolicy({ api: "https://api.example.test" });
  const withFrame = contentSecurityPolicy({ api: "https://api.example.test", frame: "https://video.example.test" });
  assert.ok(directive(withFrame, "frame-src").split(" ").includes("https://video.example.test"));
  assert.ok(!plain.includes("video.example.test"));
  assert.equal(withFrame.split("video.example.test").length - 1, 1, "one place only");
  assert.equal(withFrame.replace(" https://video.example.test", ""), plain);
});
