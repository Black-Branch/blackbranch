// Mod history's words for a ban made ON a platform (task 112): the row stream-api writes is
// action platform_<kind>, performed_by "platform:<platform>"; the moderator reads what it was and where.
// Run: node --test app/lib/platformEventWords.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { platformEventWords } from "./platformEventWords.ts";

test("each kind reads as what it was, on which platform, and by the platform", () => {
  assert.deepEqual(platformEventWords("platform_ban", "platform:twitch"), { action: "Banned on Twitch", by: "Twitch" });
  assert.deepEqual(platformEventWords("platform_timeout", "platform:kick"), { action: "Timed out on Kick", by: "Kick" });
  assert.deepEqual(platformEventWords("platform_unban", "platform:kick"), { action: "Unbanned on Kick", by: "Kick" });
  assert.deepEqual(platformEventWords("platform_removed", "platform:youtube"), { action: "Removed on YouTube", by: "YouTube" });
});

test("a Dismiss is the moderator's own row; anything else is not a platform's row", () => {
  assert.deepEqual(platformEventWords("platform_ban_dismissed", "@mo:site.test"), { action: "Platform ban dismissed", by: null });
  assert.equal(platformEventWords("ban", "@mo:site.test"), null);
  assert.equal(platformEventWords("platform_ban", "@mo:site.test"), null, "only the platform itself writes a platform row");
});
