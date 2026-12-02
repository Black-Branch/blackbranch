// The Forums tab's live feed: ONE watcher for the process while anyone watches, none otherwise; a
// change said once per room per debounce; caps per address and in all; every stream ended the moment
// the process is told to stop. The stream itself runs for real over HTTP at the end (a lifecycle
// change is verified only by running it).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { createForumLive } from "./forumLive.ts";
import { forumStream } from "./forumLiveStream.ts";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const LIMITS = { maxPerKey: 2, maxTotal: 3, debounceMs: 10, backoffMs: [5] };

/** A fake /sync: each call waits until the test hands it an answer (or the loop aborts it). */
function fakeChanges() {
  const calls: { since: string | null; resolve: (r: { next: string; rooms: string[] }) => void; reject: (e: unknown) => void }[] = [];
  const changes = (since: string | null, signal: AbortSignal) => new Promise<{ next: string; rooms: string[] }>((resolve, reject) => {
    calls.push({ since, resolve, reject });
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  return { calls, changes };
}
const sink = () => {
  const got: string[] = [];
  let closed = 0;
  return { got, closed: () => closed, s: { send: (r: string) => got.push(r), close: () => { closed++; } } };
};

test("no stream, no watcher; the first stream starts ONE; the last to leave stops it", async () => {
  const { calls, changes } = fakeChanges();
  const live = createForumLive({ changes, stop: new AbortController().signal, limits: LIMITS });
  assert.equal(live.state().watching, false);
  const a = sink(); const b = sink();
  const ua = live.subscribe("ip1", a.s)!;
  const ub = live.subscribe("ip2", b.s)!;
  await tick();
  assert.equal(calls.length, 1, "two tabs, one /sync");
  assert.equal(calls[0]!.since, null);
  ua();
  assert.equal(live.state().watching, true, "one tab still open");
  ub();
  assert.equal(live.state().watching, false);
});

test("a change reaches every stream once per room per debounce, however many events made it", async () => {
  const { calls, changes } = fakeChanges();
  const live = createForumLive({ changes, stop: new AbortController().signal, limits: LIMITS });
  const a = sink(); const b = sink();
  live.subscribe("ip1", a.s); live.subscribe("ip2", b.s);
  await tick();
  calls[0]!.resolve({ next: "b1", rooms: [] });
  await tick();
  assert.equal(calls[1]!.since, "b1", "it carries on from the position it took");
  calls[1]!.resolve({ next: "b2", rooms: ["!f"] });
  live.publish("!f"); live.publish("!f");
  await tick(30);
  assert.deepEqual(a.got, ["!f"]);
  assert.deepEqual(b.got, ["!f"]);
});

test("caps: per address, then in all — a refused stream gets null and holds nothing", () => {
  const live = createForumLive({ changes: fakeChanges().changes, stop: new AbortController().signal, limits: LIMITS });
  assert.ok(live.subscribe("ip1", sink().s));
  assert.ok(live.subscribe("ip1", sink().s));
  assert.equal(live.subscribe("ip1", sink().s), null, "a third from one address");
  assert.ok(live.subscribe("ip2", sink().s));
  assert.equal(live.subscribe("ip3", sink().s), null, "past the total");
  assert.equal(live.state().streams, 3);
});

test("RETRY: a failed /sync is tried again after its wait, from the same position", async () => {
  const { calls, changes } = fakeChanges();
  const live = createForumLive({ changes, stop: new AbortController().signal, limits: LIMITS, wait: () => tick(1).then(() => {}) });
  live.subscribe("ip1", sink().s);
  await tick();
  calls[0]!.resolve({ next: "b1", rooms: [] });
  await tick();
  calls[1]!.reject(new Error("502"));
  await tick(10);
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.since, "b1");
});

test("RESTART: the stop signal ends every stream and the watcher, and refuses new ones", async () => {
  const { calls, changes } = fakeChanges();
  const stop = new AbortController();
  const live = createForumLive({ changes, stop: stop.signal, limits: LIMITS });
  const a = sink(); const b = sink();
  live.subscribe("ip1", a.s); live.subscribe("ip2", b.s);
  await tick();
  assert.equal(calls.length, 1);
  stop.abort();
  await tick();
  assert.equal(a.closed(), 1); assert.equal(b.closed(), 1);
  assert.equal(live.state().watching, false);
  assert.equal(live.subscribe("ip3", sink().s), null);
});

// One real execution: a Node server answering with forumStream, a client reading it.
test("the stream, over real HTTP: it opens, carries a change, and ENDS when the process is told to stop", async () => {
  const { calls, changes } = fakeChanges();
  const stop = new AbortController();
  const live = createForumLive({ changes, stop: stop.signal, limits: LIMITS });
  const server = http.createServer((req, res) => {
    const ac = new AbortController();
    req.on("close", () => ac.abort());
    const r = forumStream(live, "ip1", ac.signal, 50);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (!r.body) { res.end(); return; }
    Readable.fromWeb(r.body as never).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.match(res.headers.get("cache-control") ?? "", /no-transform/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const readUntil = async (re: RegExp) => {
      while (!re.test(text)) {
        const { value, done } = await reader.read();
        if (done) return true;
        text += dec.decode(value);
      }
      return false;
    };
    await readUntil(/: open/);
    assert.match(text, /retry: 15000/);
    await tick();
    calls[0]!.resolve({ next: "b1", rooms: [] });
    await tick();
    calls[1]!.resolve({ next: "b2", rooms: ["!forum:site.test"] });
    await readUntil(/data: /);
    assert.match(text, /data: \{"room":"!forum:site\.test"\}/);
    await readUntil(/: hb/);
    const t0 = Date.now();
    stop.abort();
    const ended = await Promise.race([readUntil(/never/), tick(2000).then(() => false)]);
    assert.equal(ended, true, "the stream ended on the stop signal");
    assert.ok(Date.now() - t0 < 1000, "at once — a restart never waits on an open tab");
    assert.equal(live.state().streams, 0);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test("over the cap the route answers 429 with no stream — EventSource does not retry it", async () => {
  const live = createForumLive({ changes: fakeChanges().changes, stop: new AbortController().signal, limits: { ...LIMITS, maxPerKey: 0 } });
  const r = forumStream(live, "ip1", new AbortController().signal);
  assert.equal(r.status, 429);
});
