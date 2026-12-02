// Task 59: a site line's Twitch copy that Twitch's AutoMod held and a mod allowed. On prod
// (10-18 → 11-10) Twitch posted all 27 such copies on the Allow, but none was recorded as the
// line's copy and 3 showed on the site a second time. The resolve route now arms stream-api first
// (heldCopyArm.ts); stream-api's side — the echo taken once and recorded — is
// stream-api/held-copy.test.js. This file runs the arm for real and pins where the route calls it.
//
// Run: node --test app/lib/heldCopyArm.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { armHeldCopy } from "./heldCopyArm.ts";
import { stripComments } from "./testSource.ts";

const ROW = { site_msg_id: 212023, user_id: "55512345", text: "held words here" };

type Call = { path: string; body: unknown; timeoutMs?: number };
function recorder(answer: () => Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = async (path: string, init?: RequestInit, timeoutMs?: number) => {
    calls.push({ path, body: JSON.parse(String(init?.body)), timeoutMs });
    return answer();
  };
  return { calls, fetcher };
}

test("an Allow arms stream-api with the held row: its site line, the sender's Twitch id, the text", async () => {
  const r = recorder(async () => new Response(null, { status: 202 }));
  assert.equal(await armHeldCopy(ROW, false, r.fetcher), true);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0]!.path, "/chat/echo-copies");
  assert.deepEqual(r.calls[0]!.body, {
    nativeMsgId: 212023, heldCopy: { platform: "twitch", platformUserId: "55512345", message: "held words here" },
  });
  assert.ok((r.calls[0]!.timeoutMs ?? Infinity) <= 3_000, "the Allow never waits long on the arm");
});

test("a cancel takes the same arm back", async () => {
  const r = recorder(async () => new Response(null, { status: 202 }));
  await armHeldCopy(ROW, true, r.fetcher);
  assert.deepEqual(r.calls[0]!.body, {
    nativeMsgId: 212023, heldCopy: { platform: "twitch", platformUserId: "55512345", message: "held words here" }, cancel: true,
  });
});

test("retry and restart: the arm is built from the stored row alone, so the same row arms the same way every time", async () => {
  // Nothing from the send is needed: a restarted web server reading the row, or a second press of
  // Allow, arms identically (stream-api takes the copy once whatever the number of arms).
  const r = recorder(async () => new Response(null, { status: 202 }));
  await armHeldCopy(ROW, false, r.fetcher);
  await armHeldCopy({ ...ROW }, false, r.fetcher);
  // pg returns a bigint column as a string
  await armHeldCopy({ site_msg_id: "212023" as unknown as number, user_id: "55512345", text: "held words here" }, false, r.fetcher);
  const [first, second, third] = r.calls;
  assert.ok(first && second && third && r.calls.length === 3);
  assert.deepEqual(second.body, first.body);
  assert.deepEqual(third.body, first.body);
});

test("a Twitch chatter's own held line (no site line) is not a copy: no arm", async () => {
  const r = recorder(async () => new Response(null, { status: 202 }));
  for (const row of [{ ...ROW, site_msg_id: null }, { ...ROW, user_id: null }, { ...ROW, user_id: "" }, { ...ROW, text: "" }, { ...ROW, site_msg_id: -1 }]) {
    assert.equal(await armHeldCopy(row, false, r.fetcher), false);
  }
  assert.equal(r.calls.length, 0);
});

test("stream-api down or refusing never throws into the Allow", async () => {
  assert.equal(await armHeldCopy(ROW, false, async () => { throw new Error("ECONNREFUSED"); }), false);
  assert.equal(await armHeldCopy(ROW, false, async () => new Response(null, { status: 400 })), false);
});

test("the resolve route arms only an Allow of a linked row, BEFORE asking Twitch, and takes it back when Twitch refuses", () => {
  const raw = readFileSync(join(import.meta.dirname, "../api/mod/automod/resolve/route.ts"), "utf8");
  const src = stripComments(raw);
  const arm = src.indexOf('action === "allow" && row.site_msg_id != null ? await armHeldCopy(row) : false');
  const helix = src.indexOf('fetch("https://api.twitch.tv/helix/moderation/automod/message"');
  const refusedDisarm = src.indexOf("if (status < 200 || status >= 300) await disarm();");
  const notFound = src.indexOf("if (status === 404)");
  assert.ok(arm !== -1, "the route never arms stream-api for an allowed copy");
  assert.ok(helix !== -1 && arm < helix, "the arm must be in place before Twitch posts the copy");
  assert.ok(refusedDisarm !== -1 && refusedDisarm > helix && refusedDisarm < notFound,
    "an Allow Twitch refused (or an expired hold) must take the arm back before any answer is returned");
  assert.match(src, /armHeldCopy\(row, true\)/, "the disarm is the same arm, cancelled");
  // A Deny never arms: the only call that arms carries the allow condition above.
  assert.equal(src.split("armHeldCopy(row)").length - 1, 1, "a second, unconditional arm crept in");
  // vacuity anchor: the route was read to its end (senderOf / dropHeld follow the POST)
  assert.match(src, /async function dropHeld\(/);
  assert.match(raw.trimEnd(), /\}$/);
});
