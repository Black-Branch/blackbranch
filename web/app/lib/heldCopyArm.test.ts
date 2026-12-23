// Task 59: a site line's Twitch copy that Twitch's AutoMod held and a mod allowed. On prod
// (10-18 → 11-10) Twitch posted all 27 such copies on the Allow, but none was recorded as the
// line's copy and 3 showed on the site a second time. The resolve route now arms stream-api first
// (heldCopyArm.ts); stream-api's side — the echo taken once and recorded — is
// stream-api/held-copy.test.js. This file runs the arm for real; where the route calls it is run in
// app/api/mod/automod/resolve/twitchGone.test.ts.
//
// Run: node --test app/lib/heldCopyArm.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { armHeldCopy, heldCopyFailed } from "./heldCopyArm.ts";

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

test("a copy the browser reported failed: stream-api is told the line, and an unreachable one never throws", async () => {
  const r = recorder(async () => new Response(null, { status: 202 }));
  assert.equal(await heldCopyFailed(212023, r.fetcher), true);
  assert.deepEqual(r.calls[0], { path: "/chat/echo-copies", body: { nativeMsgId: 212023, heldCopyFailed: true }, timeoutMs: 3_000 });
  assert.equal(await heldCopyFailed(212023, async () => { throw new Error("down"); }), false);
});
