// A chat copy's failure as a delivery outcome (deliveries.ts copyOutcome): which failures can raise
// the "copies to this platform are failing" alarm. A refusal the person was told about must never
// count; what nobody explained must.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyOutcome } from "./deliveries.ts";

test("refusals the person is told about never count toward an alarm", () => {
  for (const f of [
    { error: "refused", reason: "you're banned there" },
    { error: "refused", reason: "you're timed out there" },
    { error: "refused", reason: "followers-only" },
    { error: "refused", reason: "held by AutoMod" },
    { error: "refused", reason: "Message is too long" },
    { error: "needs_reconnect" },
    { error: "missing_scope" },
  ]) assert.equal(copyOutcome({ platform: "kick", ...f }), "refused", JSON.stringify(f));
});

test("what nobody explained counts: the platform unreachable, a bare 4xx, a platform offered while not live, a link with no token", () => {
  for (const f of [
    { error: "unavailable", reason: "upstream" },
    { error: "unavailable", reason: "quota" },
    { error: "send_failed" },
    { error: "not_live" },
    { error: "not_linked" },
  ]) assert.equal(copyOutcome({ platform: "youtube", ...f }), "unexplained", JSON.stringify(f));
});

test("a copy our own policy held back is not a result", () => {
  assert.equal(copyOutcome({ platform: "twitch", error: "crosspost_locked" }), null);
  assert.equal(copyOutcome({ platform: "twitch", error: "command_native_only" }), null);
});
