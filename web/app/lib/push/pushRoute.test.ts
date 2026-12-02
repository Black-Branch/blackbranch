// /api/push's handlers (pushRoute.ts) when the person's Matrix session ENDS while the request
// resolves it (a refused refresh the account server confirms = RevokedSessionError): the answer is
// the site's one 401 "revoked" with the user and device — what tells the browser to wipe that
// device's store — never a 200 that hides it. "signed_out" likewise; a transient failure is thrown
// on (500), never mistaken for either. Plus the route's order: same-origin, signed in, then the body.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPushRoute, type PushRouteDeps } from "./pushRoute.ts";
import { RevokedSessionError, SignedOutSessionError } from "../matrixSessionCore.ts";

const WHO = { matrixId: "@ana:site.test", sessionId: "00000000-0000-4000-8000-000000000001" };
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://site.test/api/push", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

function route(o: Partial<PushRouteDeps> = {}) {
  const calls: string[] = [];
  const r = createPushRoute({
    who: async () => { calls.push("who"); return WHO; },
    status: async () => { calls.push("status"); return { state: "ready" }; },
    action: async () => { calls.push("action"); return { status: 200, body: { ok: true } }; },
    sameOrigin: () => true,
    ...o,
  });
  return { r, calls };
}

test("a session revoked while the action resolved it: 401 'revoked' with the user and device, not 200", async () => {
  for (const action of ["ensure", "kinds", "stop", "subscribe"]) {
    const { r } = route({ action: async () => { throw new RevokedSessionError("@ana:site.test", "DEVA"); } });
    const res = await r.POST(post({ action }));
    assert.equal(res.status, 401, action);
    assert.deepEqual(await res.json(), { error: "session_expired", reason: "revoked", matrixId: "@ana:site.test", deviceId: "DEVA" });
  }
  const { r } = route({ status: async () => { throw new RevokedSessionError("@ana:site.test", "DEVA"); } });
  const g = await r.GET();
  assert.equal(g.status, 401);
  assert.deepEqual(await g.json(), { error: "session_expired", reason: "revoked", matrixId: "@ana:site.test", deviceId: "DEVA" });
});

test("signed out (not confirmed gone): 401 'signed_out', which keeps the store; a transient failure is not a session end", async () => {
  const { r } = route({ action: async () => { throw new SignedOutSessionError("refused"); } });
  const res = await r.POST(post({ action: "ensure" }));
  assert.deepEqual([res.status, await res.json()], [401, { error: "session_expired", reason: "signed_out" }]);
  const t = route({ status: async () => { throw new Error("connect ECONNREFUSED"); } });
  await assert.rejects(t.r.GET(), /ECONNREFUSED/, "thrown on: the framework answers 500; nothing is wiped or signed out");
});

test("order: a cross-site POST is refused before the session is read; a refusal from the session is returned as it is", async () => {
  const cross = route({ sameOrigin: () => false });
  assert.equal((await cross.r.POST(post({ action: "stop" }))).status, 403);
  assert.deepEqual(cross.calls, []);
  const out = route({ who: async () => Response.json({ error: "sign in first" }, { status: 401 }) });
  assert.equal((await out.r.POST(post({ action: "stop" }))).status, 401);
  assert.deepEqual(out.calls, []);
  const ok = route();
  const res = await ok.r.POST(post({ action: "stop", id: "1" }));
  assert.deepEqual([res.status, await res.json(), ok.calls], [200, { ok: true }, ["who", "action"]]);
  assert.equal((await ok.r.POST(new Request("https://site.test/api/push", { method: "POST", body: "{nope" }))).status, 400);
});
