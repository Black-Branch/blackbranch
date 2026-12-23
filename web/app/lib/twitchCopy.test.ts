// A line's Twitch copy sent from the sender's own browser (twitchCopy.ts), RUN: the call made once
// per composed line, Twitch's answers judged by the server's own rule, and the send hook telling the
// sender exactly what it tells them when the server sent the copy and Twitch answered the same.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/twitchCopy.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { mountHook } from "./testDom.ts";

await import("./testTsx.ts");
const { sendTwitchCopy, copyDeadline, TWITCH_CHAT_URL } = await import("./twitchCopy.ts");
const { useSendChatMessage } = await import("./useSendChatMessage.ts");
const { useUndelivered } = await import("./undeliveredLines.ts");
const { useRefusalNote, resetRefusals } = await import("./platformRefusals.ts");

const HAND_OFF = { clientId: "client-made-up", token: "tok-made-up", body: { broadcaster_id: "9001", sender_id: "4242", message: "hello there" } };
const sent200 = () => Response.json({ data: [{ message_id: "twitch-msg-1", is_sent: true }] });
// Twitch's own sentence for `msg_rejected` (the refusal the server's copies get since 2026-11-25).
const REJECTED = "Your message could not be sent, please try again later.";
const rejected = () => Response.json({ data: [{ message_id: "", is_sent: false, drop_reason: { code: "msg_rejected", message: REJECTED } }] });
let lines = 0;
const line = () => `line-${++lines}`;
const soon = () => Date.now() + 8_000;
const settled = () => new Promise<void>((r) => setTimeout(r, 5));

test("one call to Helix with the instruction's body and headers; a second answer for the same line sends nothing", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string, init: RequestInit) => { calls.push({ url, init }); return sent200(); };
  const id = line();
  assert.deepEqual(await sendTwitchCopy(id, HAND_OFF, soon(), undefined, fetcher), { ok: true, platformMsgId: "twitch-msg-1" });
  assert.equal(await sendTwitchCopy(id, HAND_OFF, soon(), undefined, fetcher), null, "a replayed answer for the same line sent it again");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, TWITCH_CHAT_URL);
  assert.equal(calls[0]!.init.body, JSON.stringify(HAND_OFF.body));
  assert.deepEqual(calls[0]!.init.headers, { Authorization: "Bearer tok-made-up", "Client-Id": "client-made-up", "Content-Type": "application/json" });
  assert.equal(await sendTwitchCopy(line(), { token: "x" }, soon(), undefined, fetcher), null, "a malformed instruction is not sent");
  assert.equal(calls.length, 1);
});

test("Twitch's answers: a refusal, a 401, a timeout and a network failure", async () => {
  assert.deepEqual(await sendTwitchCopy(line(), HAND_OFF, soon(), undefined, async () => rejected()), { ok: false, error: "refused", reason: REJECTED, dropCode: "msg_rejected" });
  // A 401 is this line's failure (transient), never "reconnect your link".
  assert.deepEqual(await sendTwitchCopy(line(), HAND_OFF, soon(), undefined, async () => Response.json({ error: "Unauthorized", status: 401, message: "invalid access token" }, { status: 401 })),
    { ok: false, error: "send_failed" });
  const timeout = async () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  assert.deepEqual(await sendTwitchCopy(line(), HAND_OFF, soon(), undefined, timeout), { ok: false, error: "unavailable", reason: "timeout", code: "timeout" });
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  assert.deepEqual(await sendTwitchCopy(line(), HAND_OFF, soon(), undefined, offline), { ok: false, error: "unavailable", reason: "upstream", code: "network" });
});

// ── The send hook: the same story either way ─────────────────────────────────

const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; resetRefusals(); });

/** The route answering a Send-to-Twitch line, and Twitch answering its copy. `byBrowser`: the route
 *  hands the copy over (twitchSend); otherwise the route sent it and reports what Twitch said. */
function route(byBrowser: boolean, twitch: () => Response | Promise<Response>, serverAnswer: () => Response, id: number, browserAnswer?: Record<string, unknown>) {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    asked.push(u);
    if (u === TWITCH_CHAT_URL) return twitch();
    const b = JSON.parse(String(init?.body ?? "{}"));
    assert.equal(b.twitch_from_browser, true, "the composer says it can send the copy");
    return byBrowser ? Response.json(browserAnswer ?? { ok: true, posted: true, id, twitchSend: HAND_OFF }) : serverAnswer();
  }) as typeof fetch;
  return asked;
}

async function story(byBrowser: boolean, twitch: () => Response | Promise<Response>, serverAnswer: () => Response, id: number, dest: string | null = "twitch", browserAnswer?: Record<string, unknown>) {
  const v = await mountHook(() => ({ note: useRefusalNote(), mark: useUndelivered(id) }));
  const asked = route(byBrowser, twitch, serverAnswer, id, browserAnswer);
  let result: unknown;
  await v.act(async () => { result = await useSendChatMessage(() => {})("hello there", null, dest); await settled(); });
  const out = {
    note: v.current.note?.text ?? null, action: v.current.note?.action ?? null, mark: v.current.mark,
    asked: asked.filter((u) => u === TWITCH_CHAT_URL).length, result,
  };
  await v.unmount();
  resetRefusals();
  return out;
}

test("a refusal from Twitch reads the same whether the server or the browser sent the copy", async () => {
  const failure = { platform: "twitch", error: "refused", reason: REJECTED };
  const server = await story(false, rejected, () => Response.json({ error: "refused", platform: "twitch", reason: REJECTED, posted: true, id: 41, failed: [failure] }, { status: 409 }), 41);
  const browser = await story(true, rejected, () => new Response(null, { status: 500 }), 41);
  assert.equal(browser.asked, 1);
  assert.deepEqual({ ...browser, asked: 0 }, { ...server, asked: 0 });
  assert.ok(server.note, "precondition: the sender is told");
});

test("a timeout reaching Twitch reads the same either way (Send to Twitch: one quiet note)", async () => {
  const slow = async () => { throw new DOMException("The operation timed out.", "TimeoutError"); };
  const failure = { platform: "twitch", error: "unavailable", reason: "timeout" };
  const server = await story(false, slow, () => Response.json({ error: "unavailable", platform: "twitch", reason: "timeout", posted: true, id: 42, failed: [failure] }, { status: 409 }), 42);
  const browser = await story(true, slow, () => new Response(null, { status: 500 }), 42);
  assert.deepEqual({ ...browser, asked: 0 }, { ...server, asked: 0 });
});

test("a 401 reads as a missed copy, never as a link to reconnect", async () => {
  const unauthorized = () => Response.json({ error: "Unauthorized", status: 401, message: "invalid access token" }, { status: 401 });
  const failure = { platform: "twitch", error: "send_failed" };
  const server = await story(false, unauthorized, () => Response.json({ error: "send_failed", platform: "twitch", posted: true, id: 43, failed: [failure] }, { status: 409 }), 43);
  const browser = await story(true, unauthorized, () => new Response(null, { status: 500 }), 43);
  assert.deepEqual({ ...browser, asked: 0 }, { ...server, asked: 0 });
  assert.doesNotMatch(String(browser.note), /reconnect/i);
});

test("a copy that lands: no note, no mark, as when the server sent it", async () => {
  const server = await story(false, sent200, () => Response.json({ sentTo: "twitch", id: 44 }), 44);
  const browser = await story(true, sent200, () => new Response(null, { status: 500 }), 44);
  assert.equal(browser.note, null);
  assert.equal(browser.mark, null);
  assert.deepEqual({ ...browser, asked: 0, result: null }, { ...server, asked: 0, result: null });
});

test("followers-only: the browser's refusal carries the same Follow button as the server's", async () => {
  const follow = { url: "https://www.twitch.tv/somechannel", name: "Some Streamer" };
  const followersOnly = () => Response.json({ data: [{ message_id: "", is_sent: false, drop_reason: { code: "msg_followersonly", message: "Followers only." } }] });
  const failure = { platform: "twitch", error: "refused", reason: "followers-only", follow };
  const server = await story(false, followersOnly, () => Response.json({ error: "refused", platform: "twitch", reason: "followers-only", posted: true, id: 45, failed: [failure] }, { status: 409 }), 45);
  assert.equal((server.action as { href?: string } | null)?.href, follow.url, "precondition: the server route's note has the Follow button");
  const browser = await story(true, followersOnly, () => new Response(null, { status: 500 }), 45, "twitch",
    { ok: true, posted: true, id: 45, twitchSend: { ...HAND_OFF, follow } });
  assert.deepEqual({ ...browser, asked: 0 }, { ...server, asked: 0 });
});

test("send to all: a Kick failure from the server and a Twitch refusal in the browser are both named on the line", async () => {
  const dup = { platform: "kick", error: "refused", reason: "duplicate message" };
  const twitchFailure = { platform: "twitch", error: "refused", reason: REJECTED };
  const server = await story(false, rejected,
    () => Response.json({ error: "send_failed", platform: "all", posted: true, id: 46, failed: [dup, twitchFailure] }, { status: 409 }), 46, "all");
  const browser = await story(true, rejected, () => new Response(null, { status: 500 }), 46, "all",
    { sentTo: "all", platforms: [], posted: true, id: 46, failed: [dup], twitchSend: HAND_OFF });
  assert.deepEqual([...(browser.mark ?? [])].sort(), ["kick", "twitch"]);
  assert.deepEqual({ ...browser, asked: 0, result: null }, { ...server, asked: 0, result: null });
});

// ── The message box does not wait for the copy ───────────────────────────────

/** The site accepting every line at once (ids from `firstId`), and Twitch answering only when told to. */
function heldTwitch(firstId: number) {
  const site: string[] = [], reports: { id: number; ok: boolean }[] = [];
  const twitch: { message: string; answer: (r: Response) => void }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body ?? "{}"));
    if (String(url) === TWITCH_CHAT_URL) return new Promise<Response>((answer) => { twitch.push({ message: b.message, answer }); });
    if (String(url).endsWith("/copy-outcome")) { reports.push(b); return new Response(null, { status: 204 }); }
    site.push(b.message);
    return Response.json({ ok: true, posted: true, id: firstId + site.length - 1, twitchSend: { ...HAND_OFF, body: { ...HAND_OFF.body, message: b.message } } });
  }) as typeof fetch;
  return { site, twitch, reports };
}

test("a slow copy does not hold the send, and two quick lines reach Twitch in the order they were sent", async () => {
  const w = heldTwitch(60);
  const send = useSendChatMessage(() => {});
  await send("first", null, "twitch");
  await send("second", null, "twitch");
  await settled();
  assert.deepEqual(w.site, ["first", "second"], "both are on the site while the first copy is still out");
  assert.deepEqual(w.twitch.map((c) => c.message), ["first"], "the second copy waits for the first one's answer");
  w.twitch[0]!.answer(sent200());
  await settled();
  assert.deepEqual(w.twitch.map((c) => c.message), ["first", "second"]);
  w.twitch[1]!.answer(sent200());
  await settled();
  assert.deepEqual(w.reports.map((r) => [r.id, r.ok]), [[60, true], [61, true]], "each line's result is reported once");
});

test("the same words again do not wait in the box, and reach Twitch in the order they were sent", async () => {
  const w = heldTwitch(70);
  const send = useSendChatMessage(() => {});
  await send("same words", null, "twitch");
  await send("Same  words", null, "twitch");
  await settled();
  assert.deepEqual(w.site, ["same words", "Same  words"], "both are on the site while the first copy is still out");
  assert.deepEqual(w.twitch.map((c) => c.message), ["same words"]);
  w.twitch[0]!.answer(sent200());
  await settled();
  assert.deepEqual(w.twitch.map((c) => c.message), ["same words", "Same  words"]);
  w.twitch[1]!.answer(sent200());
  await settled();
});

test("a failed copy is reported before the next copy leaves; a report with no answer holds it 2 s at most", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const next = () => { const c = { asked: 0 }; void sendTwitchCopy(line(), HAND_OFF, soon(), undefined, async () => { c.asked++; return sent200(); }); return c; };
  let told: () => void = () => {};
  void sendTwitchCopy(line(), HAND_OFF, soon(), () => new Promise((r) => { told = r; }), async () => rejected());
  const second = next();
  await ticks();
  assert.equal(second.asked, 0, "the site has not heard of the failure yet");
  told();
  await ticks();
  assert.equal(second.asked, 1);
  void sendTwitchCopy(line(), HAND_OFF, soon(), () => new Promise(() => {}), async () => rejected());
  const third = next();
  await ticks();
  assert.equal(third.asked, 0);
  t.mock.timers.tick(2_000);
  await ticks();
  assert.equal(third.asked, 1);
});

test("two quick lines Twitch refuses: the sender is told once, after the box was free", async () => {
  const w = heldTwitch(80);
  const v = await mountHook(() => useRefusalNote());
  const send = useSendChatMessage(() => {});
  const followersOnly = () => Response.json({ data: [{ message_id: "", is_sent: false, drop_reason: { code: "msg_followersonly", message: "Followers only." } }] });
  await v.act(async () => { await send("one", null, "twitch"); await send("two", null, "twitch"); await settled(); });
  assert.equal(v.current, null);
  await v.act(async () => { w.twitch[0]!.answer(followersOnly()); await settled(); });
  const told = v.current as { id: number } | null;
  assert.ok(told, "the first refusal is told");
  await v.act(async () => { w.twitch[1]!.answer(followersOnly()); await settled(); });
  assert.equal((v.current as { id: number } | null)?.id, told.id, "the second adds no second note");
  await v.unmount();
});

test("a line resent while its copy is out is replayed by the site and still sends one copy", async () => {
  const w = heldTwitch(90);
  const send = useSendChatMessage(() => {});
  const id = line();
  await send("resent", null, "twitch", null, false, id);
  const replay = send("resent", null, "twitch", null, false, id);
  await settled();
  w.twitch[0]!.answer(sent200());
  await replay;
  await settled();
  assert.deepEqual(w.twitch.map((c) => c.message), ["resent"]);
});

test("a copy whose time ran out in the queue is a timeout and is never sent", async () => {
  let release: (r: Response) => void = () => {};
  const first = sendTwitchCopy(line(), HAND_OFF, soon(), undefined, () => new Promise((r) => { release = r; }));
  let asked = 0;
  const late = sendTwitchCopy(line(), HAND_OFF, Date.now() + 20, undefined, async () => { asked++; return sent200(); });
  await new Promise((r) => setTimeout(r, 40));
  release(sent200());
  assert.equal((await first)?.ok, true);
  assert.deepEqual(await late, { ok: false, error: "unavailable", reason: "timeout", code: "timeout" });
  assert.equal(asked, 0);
});

test("a copy is over inside stream-api's 30 s: a new line counts from its request, a replay from its answer", () => {
  const now = Date.now();
  assert.equal(copyDeadline(now - 5_000, false), now + 19_000, "a slow answer from the site leaves the copy less");
  const replay = copyDeadline(now - 15_000, true) - now;
  assert.ok(replay >= 8_000 && replay < 8_100, "a replay's instruction may already be 20 s old");
});
