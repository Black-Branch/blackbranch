// The Webhooks page's server half (webhooksAdmin.ts): stream-api's answers turned into the page's
// state, the actions forwarded as they are, and the Doctor's facts — the endpoint's NAME, never its
// address. stream-api is a fetch stub here.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STREAM_API_URL = "http://stream-api.test";
process.env.STREAM_API_SECRET = "s";
const { webhooksStatus, webhookAction, webhookDoctorFacts, createWebhook } = await import("./webhooksAdmin.ts");

type Call = { url: string; body: unknown };
function stub(answer: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return answer(String(url));
  }) as typeof fetch;
  return calls;
}
const EP = { id: "3", name: "Lights", url: "https://hooks.example.test/secret-path", enabled: true, events: ["tip"], failingSince: "2026-11-08T11:30:00.000Z", lastDeliveredAt: null, pending: 2, dropped: 0 };

test("the module off is a state, not an error; an unreachable chat service is an error", async () => {
  stub(() => new Response("Not Found", { status: 404 }));
  assert.deepEqual(await webhooksStatus(), { on: false, error: null, events: [], endpoints: [] });
  globalThis.fetch = (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch;
  assert.equal((await webhooksStatus()).error, "the chat service did not answer");
  stub(() => Response.json({ events: [{ id: "tip", label: "Tips", description: "d" }], endpoints: [EP] }));
  const v = await webhooksStatus();
  assert.deepEqual([v.on, v.events.map((e) => e.id), v.endpoints.length], [true, ["tip"], 1]);
});

test("actions are forwarded as they are; an unknown one or a bad id never reaches stream-api", async () => {
  const calls = stub(() => Response.json({ ok: true }));
  assert.equal((await webhookAction("3", { action: "test", extra: 1 })).status, 200);
  assert.deepEqual(calls.at(-1), { url: "http://stream-api.test/webhooks/3", body: { action: "test" } });
  await webhookAction("3", { action: "update", enabled: false, junk: "x" });
  assert.deepEqual(calls.at(-1)!.body, { action: "update", enabled: false });
  const n = calls.length;
  assert.equal((await webhookAction("3", { action: "drop-table" })).status, 400);
  assert.equal((await webhookAction("../config", { action: "test" })).status, 404);
  assert.equal(calls.length, n, "nothing reached stream-api");
  await createWebhook({ name: "Lights", url: "https://hooks.example.test/a", events: ["tip"], updatedBy: "spoofed" }, "@admin:site.test");
  assert.deepEqual(calls.at(-1), { url: "http://stream-api.test/webhooks", body: { name: "Lights", url: "https://hooks.example.test/a", events: ["tip"], updatedBy: "@admin:site.test" } });
  stub(() => new Response("Not Found", { status: 404 }));
  assert.deepEqual(await createWebhook({ name: "x", url: "https://x.example.test" }, "@a:site.test"), { status: 409, body: { error: "the Webhooks module is off" } });
});

test("the Doctor's facts carry the name and minutes failing, never the address", async () => {
  stub(() => Response.json({ events: [], endpoints: [EP, { ...EP, id: "4", name: "Box", enabled: false, failingSince: null }] }));
  const f = await webhookDoctorFacts(Date.parse("2026-11-08T12:00:00.000Z"));
  assert.deepEqual(f, { on: true, endpoints: [{ name: "Lights", enabled: true, failingMinutes: 30 }, { name: "Box", enabled: false, failingMinutes: null }] });
  assert.ok(!JSON.stringify(f).includes("hooks.example.test"), "an address reached the Doctor's facts");
  globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
  assert.equal(await webhookDoctorFacts(), null, "unreported, not 'off'");
});
