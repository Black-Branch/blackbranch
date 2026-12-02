// A route other than the token route answering "the session ended" (the push card's and the page's
// /api/push calls): the answer reaches the ONE handler — MatrixClientContext's applySessionEnd —
// by the event while the provider is mounted, or kept for the next provider when it is not, so a
// confirmed revoke ("revoked": wipe only that device's store) is never lost to a later
// "signed_out". Run for real with a window and localStorage stand-in; the wiring is read from source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

const store = new Map<string, string>();
const win = new EventTarget() as EventTarget & { CustomEvent: typeof CustomEvent };
win.CustomEvent = CustomEvent;
Object.assign(globalThis, {
  window: win,
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
});
const { reportSessionEnd, takePendingSessionEnd, discardPendingSessionEnd, SESSION_END_EVENT } = await import("./sessionEndSignal.ts");
const { pushApi } = await import("./push/pushClient.ts");

const REVOKED = { error: "session_expired", reason: "revoked", matrixId: "@ana:site.test", deviceId: "DEVA" };

test("a mounted handler takes it by the event (and claims it); nothing is kept", () => {
  store.clear();
  const got: unknown[] = [];
  const on = (e: Event) => { e.preventDefault(); got.push((e as CustomEvent).detail); };
  win.addEventListener(SESSION_END_EVENT, on);
  try {
    assert.equal(reportSessionEnd(401, REVOKED), true);
    assert.deepEqual(got, [{ status: 401, body: REVOKED }]);
    assert.equal(takePendingSessionEnd(), null);
  } finally { win.removeEventListener(SESSION_END_EVENT, on); }
});

test("no handler on this page: the answer is kept for the next provider, once", () => {
  store.clear();
  assert.equal(reportSessionEnd(401, REVOKED), true);
  assert.deepEqual(takePendingSessionEnd(), { status: 401, body: REVOKED });
  assert.equal(takePendingSessionEnd(), null, "taken once");
});

test("anything that is not a session end is nothing: no event, nothing kept", () => {
  store.clear();
  let fired = 0;
  const on = () => { fired++; };
  win.addEventListener(SESSION_END_EVENT, on);
  try {
    for (const [s, b] of [[401, { error: "sign in first" }], [200, REVOKED], [403, { reason: "revoked" }], [401, null]] as const) {
      assert.equal(reportSessionEnd(s, b), false);
    }
    assert.equal(fired, 0);
    assert.equal(takePendingSessionEnd(), null);
  } finally { win.removeEventListener(SESSION_END_EVENT, on); }
});

test("every /api/push call goes through pushApi, which hands a 401 'revoked' to that path", async () => {
  store.clear();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json(REVOKED, { status: 401 })) as typeof fetch;
  try {
    const res = await pushApi({ action: "ensure" });
    assert.equal(res?.status, 401, "the caller still gets the answer");
    assert.deepEqual(takePendingSessionEnd(), { status: 401, body: REVOKED });
  } finally { globalThis.fetch = realFetch; }
  // No other /api/push request in the card or the page's half.
  for (const f of ["app/components/NotificationsSettings.tsx", "app/lib/push/pushRoomBridge.ts"]) {
    const src = stripComments(readFileSync(join(process.cwd(), f), "utf8"));
    assert.match(src, /pushApi\(/, `${f} uses pushApi`);
    assert.ok(!/fetch\(\s*["']\/api\/push|postJson\(\s*["']\/api\/push/.test(src), `${f} has no request of its own`);
  }
});

test("a sign-in after the kept answer: it is dropped, so the NEW session is never signed out by the old one's ending", () => {
  store.clear();
  assert.equal(reportSessionEnd(401, { error: "session_expired", reason: "signed_out" }), true);
  discardPendingSessionEnd();
  assert.equal(takePendingSessionEnd(), null, "nothing reaches the next provider after a sign-in");
  // No sign-in in between: the kept answer still reaches it (the revoke is never lost).
  assert.equal(reportSessionEnd(401, REVOKED), true);
  assert.deepEqual(takePendingSessionEnd(), { status: 401, body: REVOKED });
});

test("every sign-in ends on the completion page, and it drops a kept answer BEFORE the new session is made", () => {
  const raw = readFileSync(join(process.cwd(), "app/(main)/auth/federated-complete/page.tsx"), "utf8");
  const src = stripComments(raw);
  const drop = src.indexOf("discardPendingSessionEnd();");
  const signIn = src.indexOf('signIn("federated-completion"');
  assert.ok(drop >= 0 && signIn > drop, "dropped first, then signed in");
  // Both sign-in callbacks land there (the one provider's one call site).
  for (const f of ["app/api/auth/mas-callback/route.ts", "app/api/auth/matrix-callback/route.ts"]) {
    assert.match(readFileSync(join(process.cwd(), f), "utf8"), /redirect\(new URL\(`\/auth\/federated-complete\?token=\$\{pendingToken\}`/, f);
  }
  assert.match(readFileSync(join(process.cwd(), "auth.ts"), "utf8"), /providers: \[federatedCompletionProvider\]/, "one sign-in provider");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  assert.ok(last && src.trimEnd().endsWith(last), "vacuity: the read reached the file's last line");
});

test("the ONE handler: the token route's answer and the signal both go through applySessionEnd; a kept one first", () => {
  const raw = readFileSync(join(process.cwd(), "app/lib/MatrixClientContext.tsx"), "utf8");
  const src = stripComments(raw);
  assert.match(src, /if \(res\.status === 401\) await applySessionEnd\(res\.status, await res\.json\(\)\.catch\(\(\) => null\)\);/);
  assert.match(src, /const kept = takePendingSessionEnd\(\);\s*if \(kept\) void applySessionEnd\(kept\.status, kept\.body\);/);
  assert.match(src, /claimEvent\(e\);\s*void applySessionEnd\(d\.status, d\.body\);/);
  assert.equal((src.match(/handleRevokedSession\(/g) ?? []).length, 2, "defined once, called once (from applySessionEnd)");
  assert.ok(src.indexOf("takePendingSessionEnd()") < src.indexOf("fetchFreshToken()\n      .then"), "the kept answer is acted on before the token request");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  assert.ok(last && src.trimEnd().endsWith(last), "vacuity: the read reached the file's last line");
});
