// The link-account reminder's timing policy.
//
// Pinned rule by rule: shows at zero linked accounts; a dismissal
// buys 48 h of quiet; the SECOND showing may offer "never again"; never is
// forever. The row-shaped inputs mirror site.user_nudges exactly.
// Since task 62 (one ask at a time for a newcomer): it waits until the person has said something
// in chat, and it never shows on an install with no platform to link (that offer led to "There is
// nothing to link yet").
//
// Run: node --test app/lib/nudges.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stripComments } from "./testSource.ts";
import { linkNudgeState, NUDGE_RETURN_MS } from "./nudges.ts";

const NOW = 1_800_000_000_000;
/** A person who has spoken, on an install with a platform to link, with no link of their own. */
const F = { linked: false, linkable: true, spoken: true };
const row = (agoMs: number, count: number, never = false) => ({
  dismissed_at: new Date(NOW - agoMs),
  count,
  never,
});

test("a fresh user with no links sees it — without the never-again offer", () => {
  // The FIRST showing must not offer never-again (only the second does):
  // "don't ask again" before the reminder has ever repeated is an escape
  // hatch from a nag that hasn't happened.
  assert.deepEqual(linkNudgeState(F, undefined, NOW), { show: true, offerNever: false });
});

test("linking any account retires it, regardless of dismissal state", () => {
  assert.equal(linkNudgeState({ ...F, linked: true }, undefined, NOW).show, false);
  assert.equal(linkNudgeState({ ...F, linked: true }, row(NUDGE_RETURN_MS * 10, 3), NOW).show, false);
});

test("a dismissal buys exactly 48 hours of quiet", () => {
  assert.equal(linkNudgeState(F, row(NUDGE_RETURN_MS - 1, 1), NOW).show, false,
    "still inside the window — showing again is a re-nag");
  assert.equal(linkNudgeState(F, row(NUDGE_RETURN_MS + 1, 1), NOW).show, true,
    "past the window — the reminder must return");
});

test("the second showing offers never-again", () => {
  const second = linkNudgeState(F, row(NUDGE_RETURN_MS + 1, 1), NOW);
  assert.deepEqual(second, { show: true, offerNever: true });
});

test("never is forever — no window ever reopens it", () => {
  assert.equal(linkNudgeState(F, row(NUDGE_RETURN_MS * 1000, 2, true), NOW).show, false);
});

test("a newcomer who has not said anything yet is not asked — the first message box is theirs", () => {
  assert.deepEqual(linkNudgeState({ ...F, spoken: false }, undefined, NOW), { show: false, offerNever: false });
  // and the 48 h return does not bring it back before they speak either
  assert.equal(linkNudgeState({ ...F, spoken: false }, row(NUDGE_RETURN_MS * 3, 1), NOW).show, false);
});

test("after the first message it shows (on the next load — the opener is load-time only)", () => {
  assert.equal(linkNudgeState({ ...F, spoken: true }, undefined, NOW).show, true);
});

test("an install with no platform to link never offers it, whatever else is true", () => {
  assert.equal(linkNudgeState({ ...F, linkable: false }, undefined, NOW).show, false);
  assert.equal(linkNudgeState({ ...F, linkable: false }, row(NUDGE_RETURN_MS * 10, 2), NOW).show, false);
});

// ── The route's SQL upholds the latch ────────────────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url));

test("the upsert latches `never` — a later plain dismiss cannot re-arm the nag", () => {
  // The policy above trusts row.never; this pins the WRITE side. A plain
  // dismiss upserting never=false over a stored true would quietly turn
  // "don't ask again" back into "ask again in 48 h".
  const route = stripComments(readFileSync(join(HERE, "../api/nudges/route.ts"), "utf8"));
  assert.match(route, /never = site\.user_nudges\.never OR EXCLUDED\.never/,
    "the never latch is gone from the upsert");
  assert.match(route, /count = site\.user_nudges\.count \+ 1/,
    "count no longer grows per dismissal — offerNever would never turn on");
  // And the decision must come from the ONE policy function, not a re-derive.
  assert.match(route, /linkNudgeState\(\{ linked, linkable, spoken \}, nudgeRows\[0\], Date\.now\(\)\)/,
    "the route reimplements the timing policy instead of using linkNudgeState");
  // "Has spoken" is a native line of theirs (the composer's id rides every one since v173), read
  // through the (matrix_id, client_msg_id) index — never a scan of the whole chat history.
  assert.match(route, /EXISTS \(SELECT 1 FROM site\.chat_messages WHERE matrix_id = \$1 AND client_msg_id IS NOT NULL\)/,
    "the first-message test is gone or no longer index-shaped");
  // The install's platforms come from the ONE list Linked accounts shows.
  // …minus identity-only ones (Discord, ADR 0158): the reminder promises cross-posting a Discord link never gives.
  assert.match(route, /const linkable = linkablePlatforms\(\)\.some\(\(p\) => !IDENTITY_PLATFORMS\.includes\(p\)\);/, "the no-platform rule is not the Linked accounts list, minus identity-only platforms");
  // The answer carries `spoken` so the client's first-visit hello waits for it too.
  assert.match(route, /link_account: linkNudgeState\(\{ linked, linkable, spoken \}, nudgeRows\[0\], Date\.now\(\)\),\s*spoken,/);
  assert.match(route.trimEnd(), /\n\}$/, "END anchor");
});
