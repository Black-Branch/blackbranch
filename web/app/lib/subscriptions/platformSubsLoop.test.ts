// When the platforms are asked (platformSubs.ts's loop) on a fake clock, and what is asked of Twitch
// and Kick over the wire, with fakes. No platform and no database.
// Run: node --test app/lib/subscriptions/platformSubsLoop.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import type { PlatformLevels } from "../countsAsLevels.ts";
import { createPlatformSubsLoop } from "./platformSubs.ts";
import { readTwitchSubs } from "./twitchSubs.ts";
import { KICK_SUB_EVENTS, subscribeKick, unsubscribeKick } from "./kickSubs.ts";

const NOTHING: PlatformLevels = { twitch: { tier1: null, tier2: null, tier3: null }, kick: { sub: null }, youtube: { member: null } };
const MIN = 60_000, HOUR = 60 * MIN;

function rig() {
  const w = { levels: NOTHING, now: 1_000_000, did: [] as string[], lines: [] as string[], scope: true, fail: "", kick: "ok" as "ok" | "not_set_up", kickState: [] as (boolean | null)[], open: false };
  const act = (what: string) => { w.did.push(what); if (w.fail && what.startsWith(w.fail)) throw new Error("it is down"); };
  const loop = createPlatformSubsLoop({
    levels: () => w.levels, now: () => w.now,
    adapter: async () => ({
      retier: async (p) => { act(`retier ${p}`); return 0; },
      readTwitch: async (ids) => { act(`twitch ${ids ? ids.join() : "all"}`); return w.scope ? { written: 0 } : "no_scope"; },
      readYouTube: async () => { act("youtube"); return 0; },
    }),
    kick: async (on) => { act(`kick ${on ? "on" : "off"}`); return w.kick; },
    kickState: (c) => { w.kickState.push(c); },
    session: { ensure: async () => { w.open = true; }, stop: () => { w.open = false; } },
    log: { log: (l: string) => { w.lines.push(l); }, warn: (l: string) => { w.lines.push(l); } } as never,
  });
  /** Tick every 15 s for `ms`; what was done meanwhile. */
  const run = async (ms: number) => {
    const from = w.did.length;
    for (const end = w.now + ms; w.now < end;) { w.now += 15_000; await loop.tick(); }
    return w.did.slice(from);
  };
  return { w, loop, run };
}
const TW = (tier1: string): PlatformLevels => ({ ...NOTHING, twitch: { tier1, tier2: null, tier3: null } });

test("everything counts for Nothing: no call, no write, no socket, ever", async () => {
  const { w, run } = rig();
  assert.deepEqual(await run(3 * 24 * HOUR), []);
  assert.equal(w.open, false);
  assert.deepEqual([w.lines, w.kickState], [[], []]);
});

test("Twitch: read when it is switched on, daily, and again when the table changes; off closes the session", async () => {
  const { w, run } = rig();
  w.levels = TW("supporter");
  assert.deepEqual(await run(15_000), ["retier twitch", "twitch all"]);
  await run(15_000);
  assert.equal(w.open, true);
  assert.deepEqual(await run(23 * HOUR), []);
  assert.deepEqual(await run(HOUR), ["twitch all"]);
  w.levels = TW("gold");
  assert.deepEqual(await run(MIN), ["retier twitch", "twitch all"]);
  w.levels = NOTHING;
  assert.deepEqual(await run(48 * HOUR), []);
  assert.equal(w.open, false);
});

test("without the permission: one line, no session, asked again quietly — and started within a minute of it", async () => {
  const { w, run } = rig();
  w.levels = TW("supporter"); w.scope = false;
  await run(HOUR);
  assert.equal(w.lines.length, 1);
  assert.match(w.lines[0]!, /channel:read:subscriptions/);
  assert.equal(w.open, false);
  w.scope = true;
  assert.ok((await run(MIN)).includes("twitch all"));
  await run(MIN);
  assert.equal(w.open, true);
});

test("events are collected for ten seconds and read once; a fresh session reads everybody, at most every five minutes", async () => {
  const { w, loop, run } = rig();
  w.levels = TW("supporter");
  await run(30_000);
  loop.hint("5"); loop.hint("6"); loop.hint("5"); loop.hint(undefined); loop.hint("not an id");
  await loop.tick();
  assert.equal(w.did.at(-1), "twitch all", "read before the burst was over");
  assert.deepEqual(await run(MIN), ["twitch 5,6"]);
  await run(10 * MIN);
  loop.freshSession();
  assert.deepEqual(await run(15_000), ["twitch all"]);
  loop.freshSession();
  assert.deepEqual(await run(4 * MIN), []);
  assert.deepEqual(await run(MIN), ["twitch all"]);
});

test("a failed read is tried again after 5, 10, 20, 40 minutes, then hourly, one line each", async () => {
  const { w, run } = rig();
  w.levels = TW("supporter"); w.fail = "twitch";
  const tries = async (ms: number) => (await run(ms)).filter((x) => x === "twitch all").length;
  assert.equal(await tries(15_000), 1);
  assert.equal(await tries(5 * MIN), 1);
  assert.equal(await tries(9 * MIN), 0);
  assert.equal(await tries(MIN), 1);
  assert.equal(await tries((20 + 40 + 60 + 60) * MIN), 4);
  assert.equal(w.lines.length, 7);
  w.fail = "";
  assert.equal(await tries(HOUR), 1);
});

test("a changed table that could not be applied is applied later, and nothing is read before it is", async () => {
  const { w, run } = rig();
  w.levels = TW("supporter"); w.fail = "retier";
  assert.deepEqual(await run(MIN), ["retier twitch"]);
  w.fail = "";
  assert.deepEqual(await run(5 * MIN), ["retier twitch", "twitch all"]);
});

test("Kick: its events are checked daily while it counts, and stopped — retried — once it does not", async () => {
  const { w, run } = rig();
  w.levels = { ...NOTHING, kick: { sub: "supporter" } };
  assert.deepEqual(await run(15_000), ["retier kick", "kick on"]);
  assert.deepEqual(await run(24 * HOUR), ["kick on"]);
  assert.equal(w.kickState.at(-1), true);
  w.kick = "not_set_up";
  await run(24 * HOUR);
  assert.equal(w.kickState.at(-1), false);
  w.fail = "kick off"; w.levels = NOTHING;
  assert.deepEqual(await run(15_000), ["kick off"]);
  assert.equal(w.kickState.at(-1), null);
  w.fail = "";
  assert.deepEqual(await run(HOUR), ["kick off"]);
  assert.deepEqual(await run(48 * HOUR), []);
});

test("YouTube: the chat is read every five minutes", async () => {
  const { w, run } = rig();
  w.levels = { ...NOTHING, youtube: { member: "supporter" } };
  assert.equal((await run(HOUR)).filter((x) => x === "youtube").length, 12);
});

// ── Twitch over the wire ────────────────────────────────────────────────────────────────────────
const CAP = { token: "tok", actorPlatformId: "10" };
const answering = (body: unknown, status = 200) => {
  const urls: URL[] = [];
  return { urls, f: (async (u: string) => { urls.push(new URL(u)); return new Response(JSON.stringify(body), { status }); }) as typeof fetch };
};

test("Twitch: the levels of the ids asked about; gifted and Prime count, a free trial and a stranger do not", async () => {
  const row = (user_id: string, tier: string, over = {}) => ({ user_id, tier, is_gift: false, ...over });
  const { urls, f } = answering({ data: [row("1", "1000"), row("2", "2000", { is_gift: true }), row("3", "3000"), row("4", "1000", { is_free_trial: true }), row("99", "3000")] });
  const subs = await readTwitchSubs(["1", "2", "3", "4", "5"], CAP, "client", f);
  assert.deepEqual([...subs], [["1", "tier1"], ["2", "tier2"], ["3", "tier3"]]);
  assert.equal(urls[0]!.searchParams.get("broadcaster_id"), "10");
  assert.deepEqual(urls[0]!.searchParams.getAll("user_id"), ["1", "2", "3", "4", "5"]);
  assert.equal(urls[0]!.searchParams.get("first"), "100", "the default page of 20 would cut the answer short");
});

test("Twitch: an error, another shape or an unknown tier is a failed read, never 'not subscribed'", async () => {
  for (const [body, status] of [[{ message: "no" }, 401], [{}, 500], [{}, 200], [null, 200], [{ data: [{ user_id: "1", tier: "4000" }] }, 200]] as const) {
    await assert.rejects(readTwitchSubs(["1"], CAP, "client", answering(body, status).f), `${status} ${JSON.stringify(body)}`);
  }
  assert.equal((await readTwitchSubs(["1"], CAP, "client", answering({ data: [], pagination: {} }).f)).size, 0);
  // A cursor on a complete answer (Twitch gives one "even on the last page") does not lose the subs in it.
  assert.equal((await readTwitchSubs(["1"], CAP, "client", answering({ data: [{ user_id: "1", tier: "1000" }], pagination: { cursor: "x" } }).f)).get("1"), "tier1");
});

// ── Kick's event subscriptions ──────────────────────────────────────────────────────────────────
test("Kick: only the missing events are asked for, a refused one is an error, and only this site's are taken off", async () => {
  const calls: string[] = [];
  let have: { id: string; event: string; broadcaster_user_id: number }[] = [{ id: "a", event: KICK_SUB_EVENTS[0]!, broadcaster_user_id: 900 }, { id: "chat", event: "chat.message.sent", broadcaster_user_id: 900 }];
  let refuse = false;
  const app = { token: "tok", broadcasterId: "900", fetchImpl: (async (u: string, init: RequestInit) => {
    calls.push(`${init.method} ${new URL(u).search}`);
    if (init.method === "GET") return Response.json({ data: have });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const b = JSON.parse(String(init.body));
    assert.deepEqual([b.broadcaster_user_id, b.method], [900, "webhook"]);
    const made = (b.events as { name: string; version: number }[]).map((e, i) => (refuse && i ? { name: e.name, error: "no" } : { name: e.name, version: 1, subscription_id: `n${i}` }));
    have = [...have, ...made.filter((m) => "subscription_id" in m).map((m) => ({ id: String((m as { subscription_id: string }).subscription_id), event: m.name, broadcaster_user_id: 900 }))];
    return Response.json({ data: made });
  }) as typeof fetch };
  refuse = true;
  await assert.rejects(subscribeKick(app), /gifts/);
  refuse = false;
  await subscribeKick(app);
  await subscribeKick(app);
  assert.deepEqual(have.map((h) => h.event).sort(), [...KICK_SUB_EVENTS, "chat.message.sent"].sort());
  assert.equal(calls.filter((c) => c.startsWith("POST")).length, 2, "asked for events it already had");
  await unsubscribeKick(app);
  assert.equal(calls.at(-1), "DELETE ?id=a&id=n0&id=n0");
});
