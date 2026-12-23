// Why a Twitch copy sent from the sender's browser did not arrive, from the send to the record: the
// real send (twitchCopy.ts), its real report, and the handler the route runs (twitchCopyReport.ts).
// Whose line it is and the real tables: twitchCopyReport.db.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { sendTwitchCopy, reportTwitchCopy } from "./twitchCopy.ts";
import { createCopyReportHandler } from "./twitchCopyReport.ts";

const HAND_OFF = { clientId: "client-made-up", token: "tok-made-up", body: { broadcaster_id: "9001", sender_id: "4242", message: "hello there" } };

type Recorded = { path: string; outcome: string; code: string | null | undefined };
function server() {
  const recorded: Recorded[] = [], failed: number[] = [];
  const handle = createCopyReportHandler({
    user: async () => "@casey:site.test",
    query: async () => ({ rows: [{}] }),
    record: (path, outcome, d) => { recorded.push({ path, outcome, code: d.code }); },
    failed: async (id) => { failed.push(id); },
    limited: () => false,
  });
  const post = (body: string) => handle(new Request("http://site.test/api/chat/copy-outcome", { method: "POST", body }));
  return { recorded, failed, post };
}

test("a copy that could not reach Twitch is recorded with which of the four causes it was", async () => {
  const throws = (err: unknown) => async (): Promise<Response> => { throw err; };
  const answers = (status: number) => async () => new Response("", { status });
  const cases: [string, () => Promise<Response>, string][] = [
    ["no answer in time", throws(new DOMException("The operation timed out.", "TimeoutError")), "browser.timeout"],
    ["no connection, or blocked in the browser", throws(new TypeError("Failed to fetch")), "browser.network"],
    ["Twitch's rate limit", answers(429), "browser.http_429"],
    ["Twitch is down", answers(503), "browser.http_503"],
  ];
  const { recorded, post } = server();
  for (const [i, [what, twitch, code]] of cases.entries()) {
    const r = await sendTwitchCopy(`why-${i}`, HAND_OFF, Date.now() + 8_000, undefined, twitch);
    assert.ok(r && !r.ok, what);
    let answered: Promise<Response> | undefined;
    void reportTwitchCopy(i + 1, r, (_url, init) => (answered = post(String(init.body))));
    assert.equal((await answered!).status, 204, what);
    assert.deepEqual(recorded.at(-1), { path: "chat-copy/twitch", outcome: "unexplained", code }, what);
  }
  assert.equal(recorded.length, cases.length);
});

test("stream-api is told of a failed copy once, and never of one that landed or a report that is refused", async () => {
  const { failed, post } = server();
  const say = (b: Record<string, unknown>) => post(JSON.stringify(b));
  await say({ id: 1, ok: true });
  await say({ id: 2, ok: false, error: "made_up" });
  assert.deepEqual(failed, []);
  await say({ id: 3, ok: false, error: "refused", dropCode: "msg_rejected" });
  await say({ id: 3, ok: false, error: "refused", dropCode: "msg_rejected" });
  assert.deepEqual(failed, [3]);
});

test("any other word from a browser is not stored: the record stays the plain error", async () => {
  const { recorded, post } = server();
  let id = 0;
  const codeFor = async (body: Record<string, unknown>) => {
    assert.equal((await post(JSON.stringify({ id: ++id, ok: false, ...body }))).status, 204);
    return recorded.at(-1)!.code;
  };
  for (const code of [
    undefined, null, 429, ["timeout"], { code: "timeout" }, "", "made_up", "Timeout", " timeout", "timeout\n", "timeout network",
    "network".repeat(5_000), "internal", "youtube.quota", "kick.http_503", "http_503",
    "twitch.http_399", "twitch.http_600", "twitch.http_200", "twitch.http_50", "twitch.http_5030", "twitch.http_-503", "twitch.http_５０３",
  ]) assert.equal(await codeFor({ error: "unavailable", code }), "browser.unavailable", JSON.stringify(code)?.slice(0, 40));
  // The edges of the range that is taken.
  assert.equal(await codeFor({ error: "unavailable", code: "twitch.http_400" }), "browser.http_400");
  assert.equal(await codeFor({ error: "unavailable", code: "twitch.http_599" }), "browser.http_599");
  // A cause rides only on the error it belongs to.
  assert.equal(await codeFor({ error: "send_failed", code: "timeout" }), "browser.send_failed");
  assert.equal(await codeFor({ error: "refused", code: "network", dropCode: "msg_duplicate" }), "msg_duplicate");
});
