// The Twitch EventSub session (twitchEventSub.ts) against a fake socket and a fake Helix: dormant
// without the permission, subscribed on a fresh session, Twitch's own handoff followed only to
// Twitch's host, a closed socket opened again, and a stop that stays stopped.
// Run: node --test app/lib/twitchEventSub.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTwitchEventSub } from "./twitchEventSub.ts";
import { EVENTSUB_WS_URL } from "./twitchEventSubUrl.ts";

class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  closed = false;
  readonly url: string;
  constructor(url: string) { super(); this.url = url; FakeSocket.all.push(this); }
  close() { if (this.closed) return; this.closed = true; this.dispatchEvent(new Event("close")); }
  say(type: string, payload: object = {}) {
    this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify({ metadata: { message_type: type }, payload }) }));
  }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function session(over: { token?: () => { token: string; actorPlatformId: string } | null; status?: () => number } = {}) {
  FakeSocket.all = [];
  const asked: { type: string; version: string; condition: Record<string, string> }[] = [];
  const events: [string | undefined, unknown][] = [];
  const lines: string[] = [];
  const keep = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  let fresh = 0;
  const s = createTwitchEventSub<{ user_id?: string }>({
    name: "x", clientId: () => "client",
    token: async () => (over.token ? over.token() : { token: "t", actorPlatformId: "10" }),
    subscriptions: [{ type: "channel.subscribe", version: "1", condition: (id) => ({ broadcaster_user_id: id }) }],
    onEvent: (type, e) => { events.push([type, e]); },
    onFresh: () => { fresh++; },
    words: { dormant: "dormant", connected: "connected" },
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    fetchImpl: (async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      asked.push({ type: b.type, version: b.version, condition: b.condition });
      return new Response("", { status: over.status?.() ?? 202 });
    }) as typeof fetch,
    log: { log: keep, warn: keep, error: keep },
  });
  return { s, asked, events, lines, fresh: () => fresh };
}

test("without the permission: no socket, and one line however often it is asked", async () => {
  const h = session({ token: () => null });
  for (let i = 0; i < 5; i++) await h.s.ensure();
  assert.equal(FakeSocket.all.length, 0);
  assert.deepEqual(h.lines, ["[x] dormant"]);
});

test("a fresh session subscribes as the broadcaster, and hands its events on", async () => {
  const h = session();
  await h.s.ensure();
  await h.s.ensure();
  assert.deepEqual(FakeSocket.all.map((x) => x.url), [EVENTSUB_WS_URL], "one socket");
  FakeSocket.all[0]!.say("session_welcome", { session: { id: "s1" } });
  await settle();
  assert.deepEqual(h.asked, [{ type: "channel.subscribe", version: "1", condition: { broadcaster_user_id: "10" } }]);
  assert.equal(h.fresh(), 1);
  FakeSocket.all[0]!.say("notification", { subscription: { type: "channel.subscribe" }, event: { user_id: "5" } });
  assert.deepEqual(h.events, [["channel.subscribe", { user_id: "5" }]]);
  h.s.stop();
});

test("Twitch's handoff is followed on Twitch's host without subscribing again; any other address starts fresh", async () => {
  const h = session();
  await h.s.ensure();
  FakeSocket.all[0]!.say("session_welcome", { session: { id: "s1" } });
  await settle();
  const next = "wss://eventsub.wss.twitch.tv/ws?reconnect_id=abc";
  FakeSocket.all[0]!.say("session_reconnect", { session: { reconnect_url: next } });
  assert.equal(FakeSocket.all[1]!.url, next);
  FakeSocket.all[1]!.say("session_welcome", { session: { id: "s1" } });
  FakeSocket.all[0]!.close();
  await settle();
  assert.equal(h.asked.length, 1, "a handoff carries its subscriptions");
  assert.equal(h.fresh(), 1);
  assert.equal(FakeSocket.all.length, 2, "the superseded socket's close opened another");
  FakeSocket.all[1]!.say("session_reconnect", { session: { reconnect_url: "wss://evil.test/ws" } });
  assert.equal(FakeSocket.all[2]!.url, EVENTSUB_WS_URL, "an address off Twitch's host was dialled");
  assert.ok(FakeSocket.all[1]!.closed);
  h.s.stop();
});

test("a closed socket is opened again; refused subscriptions wait longer each time; a stop stays stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let status = 403;
  const h = session({ status: () => status });
  await h.s.ensure();
  const round = async (ms: number) => {
    const n = FakeSocket.all.length;
    FakeSocket.all[n - 1]!.say("session_welcome", { session: { id: `s${n}` } });
    await settle();
    FakeSocket.all[n - 1]!.close();
    t.mock.timers.tick(ms - 1);
    await settle();
    assert.equal(FakeSocket.all.length, n, `opened again before ${ms} ms`);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(FakeSocket.all.length, n + 1, `not opened again after ${ms} ms`);
  };
  await round(1_000);
  await round(2_000);
  await round(4_000);
  assert.equal(h.fresh(), 0);
  status = 202;
  await round(1_000);
  h.s.stop();
  const n = FakeSocket.all.length;
  t.mock.timers.tick(120_000);
  await settle();
  assert.equal(FakeSocket.all.length, n, "a stopped session came back");
});
